import { hash } from "@node-rs/argon2";
import { AttemptStatus, PrismaClient, Role } from "@prisma/client";

// @node-rs/argon2 Algorithm.Argon2id numeric value (avoids TS2748 with isolatedModules).
const ARGON2ID = 2;

const prisma = new PrismaClient();

const DEMO_MEMBER_EMAIL = "member.demo@cooperative.example";
const DEMO_VIEWER_EMAIL = "viewer.demo@cooperative.example";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function hashPassword(password: string): Promise<string> {
  // FR-01: password is trimmed, never lowercased, and hashed with Argon2id.
  return hash(password.trim(), {
    algorithm: ARGON2ID,
  });
}

async function upsertUser(params: {
  email: string;
  password: string;
  role: Role;
  isDemo: boolean;
}) {
  const email = normalizeEmail(params.email);
  const passwordHash = await hashPassword(params.password);

  return prisma.user.upsert({
    where: { email },
    update: {
      passwordHash,
      role: params.role,
      isDemo: params.isDemo,
      adultDeclared: true,
    },
    create: {
      email,
      passwordHash,
      role: params.role,
      isDemo: params.isDemo,
      adultDeclared: true,
    },
  });
}

async function seedContributions(userId: string) {
  // Fictional demo records referencing anonymised plan names from knowledge/cards.
  const entries: Array<{
    plan: string;
    amountKobo: number;
    reference: string;
    status: AttemptStatus;
  }> = [
    {
      plan: "SPRINT",
      amountKobo: 400000,
      reference: "DEMO-SPRINT-0001-SUCCESS",
      status: AttemptStatus.SUCCESS,
    },
    {
      plan: "STEADY",
      amountKobo: 150000,
      reference: "DEMO-STEADY-0002-FAILED",
      status: AttemptStatus.FAILED,
    },
    {
      plan: "FOOD BASKET",
      amountKobo: 200000,
      reference: "DEMO-FOOD-0003-PENDING",
      status: AttemptStatus.PENDING,
    },
  ];

  for (const entry of entries) {
    const existingAttempt = await prisma.contributionAttempt.findUnique({
      where: { reference: entry.reference },
      select: { id: true },
    });

    if (existingAttempt) {
      continue;
    }

    await prisma.contribution.create({
      data: {
        userId,
        plan: entry.plan,
        amountKobo: entry.amountKobo,
        attempts: {
          create: {
            reference: entry.reference,
            status: entry.status,
          },
        },
      },
    });
  }
}

async function main() {
  const adminEmail = requireEnv("ADMIN_EMAIL");
  const adminPassword = requireEnv("ADMIN_PASSWORD");
  const demoMemberPassword = requireEnv("DEMO_MEMBER_PASSWORD");
  const demoViewerPassword = requireEnv("DEMO_VIEWER_PASSWORD");

  const member = await upsertUser({
    email: DEMO_MEMBER_EMAIL,
    password: demoMemberPassword,
    role: Role.MEMBER,
    isDemo: true,
  });

  await upsertUser({
    email: DEMO_VIEWER_EMAIL,
    password: demoViewerPassword,
    role: Role.VIEWER,
    isDemo: true,
  });

  await upsertUser({
    email: adminEmail,
    password: adminPassword,
    role: Role.ADMIN,
    isDemo: false,
  });

  await seedContributions(member.id);

  console.log(
    "Seed completed: demo member, demo viewer, admin, and 3 fictional contributions (including 1 FAILED attempt).",
  );
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Seed failed:", message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
