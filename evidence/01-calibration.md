# Calibration Results (40 Questions — Calibration Set Only)

- **Date:** 2027-01-01
- **Model:** `gemini-embedding-001` (`768` dimensions, L2-normalized)
- **Chunks queried:** `33` (`APPROVED` cards in `stilltrue`)
- **Held-out set:** **NOT run**
- **Raw data:** `evidence/01-calibration-raw.json` (reproducible via `npm run calibrate`)

## Distance Summary

| Group | Count | Min | Median | Max |
| --- | ---: | ---: | ---: | ---: |
| Answerable — best correct card (top 5) | 30 / 30 | `0.1346` (`CAL-A27`) | `0.2663` (`CAL-A25`) | `0.3299` (`CAL-A16`) |
| Answerable — best wrong card (top 5) | 30 | `0.2702` (`CAL-A02`) | `0.3348` (`CAL-A23`) | `0.4139` (`CAL-A30`) |
| Unanswerable — closest card | 10 / 10 | `0.2163` (`CAL-U02`) | `0.3307` (`CAL-U05`) | `0.4173` (`CAL-U06`) |

## Top-K Comparison (1, 3, 5)

| Threshold | K=1 (Hit / Unans Pass) | K=3 (Hit / Unans Pass) | K=5 (Hit / Unans Pass) |
| ---: | --- | --- | --- |
| `0.26` | 12/30, 2/10 | 12/30, 2/10 | 12/30, 2/10 |
| `0.28` | 19/30, 2/10 | 19/30, 2/10 | 19/30, 2/10 |
| `0.30` | 23/30, 3/10 | 24/30, 3/10 | 24/30, 3/10 |
| `0.32` | 26/30, 3/10 | 27/30, 3/10 | 27/30, 3/10 |
| **`0.33`** | 29/30, 5/10 | **30/30, 5/10** | 30/30, 5/10 |
| `0.34` | 29/30, 6/10 | 30/30, 6/10 | 30/30, 6/10 |
| `0.36` | 29/30, 8/10 | 30/30, 8/10 | 30/30, 8/10 |
| `0.40` | 29/30, 9/10 | 30/30, 9/10 | 30/30, 9/10 |
| `0.42` | 29/30, 10/10 | 30/30, 10/10 | 30/30, 10/10 |

## Recommendation

- **`TOP_K = 3`**: smallest K achieving full recall (`30/30`). `K=1` drops to `29/30` (misses `CAL-A02`); `K=5` adds no recall over `K=3` and increases prompt size/distractors.
- **`DISTANCE_THRESHOLD = 0.33`** *(proposed for approval)*: retrieves **30/30** answerable cards while blocking **5/10** unanswerable questions at retrieval (`CAL-U05` `0.3307`, `CAL-U10` `0.3435`, `CAL-U01` `0.3484`, `CAL-U07` `0.3654`, `CAL-U06` `0.4173`).
  - *(Stricter alternative: `0.32` blocks 7/10 unanswerables at retrieval, but misses 3/30 answerables: `CAL-A16` `0.3299`, `CAL-A20` `0.3203`, `CAL-A29` `0.3203`.)*

## Observed Failures (Honest Report)

1. **Top-1 ranking miss (`CAL-A02`):** *"Once my savings cycle finishes, what review stage comes before any payout is approved?"*
   - Expected `ST-02` / `ST-31`, got `ST-18` at `0.2702` (#1) and `ST-02` at `0.2901` (#3). Fixed by `TOP_K = 3`.
2. **In-domain missing-detail unanswerables passing `0.33` (5 of 10):**
   - `CAL-U02` → `ST-22` (`0.2163`): registration number (PRD OQ-10)
   - `CAL-U03` → `ST-33` (`0.2164`): daily contribution on DAILY (PRD OQ-06; `ST-33`'s own sample question asks *"How much do I pay daily?"*)
   - `CAL-U09` → `ST-33` (`0.2832`): DAILY cycle length (PRD OQ-06; `ST-33`'s own sample question asks *"How long is DAILY?"*)
   - `CAL-U08` → `ST-06` (`0.3228`): tax certificate
   - `CAL-U04` → `ST-20` (`0.3270`): exact annual loan interest percentage
   - **Implication:** Vector distance alone cannot separate missing-detail questions on the right topic card from answerable ones. The PRD section 7 generation prompt (`NO_ANSWER`) plus server-side grounding checks must catch and refuse these 5.

## Full Calibration Scores

### Answerable (30)

| ID | Expected | Best Correct (rank) | Best Wrong | Top-1 | Question |
| --- | --- | --- | --- | --- | --- |
| CAL-A01 | ST-01 | ST-01 @ `0.2815` (#1) | ST-06 @ `0.3238` | OK | Apart from helping people save, what community activities does the Cooperative support? |
| CAL-A02 | ST-02, ST-31 | ST-02 @ `0.2901` (#3) | ST-18 @ `0.2702` | WRONG | Once my savings cycle finishes, what review stage comes before any payout is approved? |
| CAL-A03 | ST-03 | ST-03 @ `0.2661` (#1) | ST-04 @ `0.3273` | OK | Do I need to supply next of kin details when creating a Cooperative member account? |
| CAL-A04 | ST-04 | ST-04 @ `0.2798` (#1) | ST-17 @ `0.3266` | OK | What is the minimum age allowed for opening a Cooperative savings account? |
| CAL-A05 | ST-05, ST-33 | ST-33 @ `0.3028` (#1) | ST-06 @ `0.3058` | OK | Which savings programme charges zero upfront money to sign up? |
| CAL-A06 | ST-06 | ST-06 @ `0.2450` (#1) | ST-10 @ `0.2713` | OK | Name the four savings programmes available on the platform. |
| CAL-A07 | ST-07 | ST-07 @ `0.2824` (#1) | ST-31 @ `0.3874` | OK | How many days is the contribution window for SPRINT before review starts? |
| CAL-A08 | ST-08, ST-10 | ST-08 @ `0.2549` (#1) | ST-06 @ `0.3235` | OK | What final target balance is shown for the STEADY savings programme? |
| CAL-A09 | ST-09 | ST-09 @ `0.2438` (#1) | ST-10 @ `0.3203` | OK | What kind of food supplies are included when a member completes FOOD BASKET? |
| CAL-A10 | ST-10 | ST-10 @ `0.2492` (#1) | ST-09 @ `0.2920` | OK | How does the payout value of FOOD BASKET compare with the cash targets of SPRINT and STEADY? |
| CAL-A11 | ST-11 | ST-11 @ `0.3110` (#1) | ST-12 @ `0.3587` | OK | Is there any limit on holding several savings accounts at the same time? |
| CAL-A12 | ST-12 | ST-12 @ `0.2617` (#1) | ST-32 @ `0.3241` | OK | If I currently keep 10 active accounts, can my next running cycle drop down to 8? |
| CAL-A13 | ST-13, ST-21 | ST-21 @ `0.3073` (#1) | ST-25 @ `0.3448` | OK | Should I transfer my weekly savings directly to an agent's personal bank account? |
| CAL-A14 | ST-14 | ST-14 @ `0.2258` (#1) | ST-15 @ `0.3165` | OK | When my wallet cannot cover even a single full account, how is the missed contribution penalty calculated? |
| CAL-A15 | ST-15 | ST-15 @ `0.2096` (#1) | ST-14 @ `0.3490` | OK | What happens if I put extra money into my wallet before my scheduled deductions are due? |
| CAL-A16 | ST-16 | ST-16 @ `0.3299` (#1) | ST-28 @ `0.4095` | OK | What details must I attach when raising a ticket for a bank transfer that has not reflected? |
| CAL-A17 | ST-17, ST-29 | ST-17 @ `0.2781` (#1) | ST-12 @ `0.3891` | OK | Who should I speak to if I want to terminate my savings account before maturity? |
| CAL-A18 | ST-18 | ST-18 @ `0.2580` (#1) | ST-31 @ `0.3640` | OK | Within how many days is settlement handled after verification succeeds? |
| CAL-A19 | ST-19, ST-20 | ST-19 @ `0.2715` (#1) | ST-02 @ `0.3995` | OK | Who decides whether a member qualifies for a loan and how much they can receive? |
| CAL-A20 | ST-20 | ST-20 @ `0.3203` (#1) | ST-19 @ `0.3967` | OK | Where can I find out about loan repayment schedules and any applicable charges? |
| CAL-A21 | ST-21 | ST-21 @ `0.2176` (#1) | ST-22 @ `0.3171` | OK | Is the Cooperative's statement about money safety backed by government insurance? |
| CAL-A22 | ST-22, ST-01 | ST-22 @ `0.2278` (#1) | ST-26 @ `0.2917` | OK | What type of legal entity does the Cooperative say it is registered as? |
| CAL-A23 | ST-23 | ST-23 @ `0.2589` (#1) | ST-30 @ `0.3348` | OK | Will Cooperative staff ever ask me to give them my one-time passcode? |
| CAL-A24 | ST-24 | ST-24 @ `0.2082` (#1) | ST-25 @ `0.3574` | OK | On which day after signing up does my referral link become available? |
| CAL-A25 | ST-25 | ST-25 @ `0.2663` (#1) | ST-17 @ `0.3531` | OK | What do I receive at withdrawal if I do not bring in a qualifying referral? |
| CAL-A26 | ST-26 | ST-26 @ `0.2637` (#1) | ST-05 @ `0.4015` | OK | What version label does the registration form show for the Terms and Conditions? |
| CAL-A27 | ST-27 | ST-27 @ `0.1346` (#1) | ST-26 @ `0.3106` | OK | If the Cooperative updates its programme rules, do older ongoing plans have to follow them too? |
| CAL-A28 | ST-28 | ST-28 @ `0.2894` (#1) | ST-14 @ `0.2903` | OK | Can members clear defaults straight from their wallet on the platform? |
| CAL-A29 | ST-29 | ST-29 @ `0.3203` (#1) | ST-30 @ `0.3760` | OK | Besides sending an email, what other way can I reach customer support inside the app? |
| CAL-A30 | ST-30 | ST-30 @ `0.2954` (#1) | ST-16 @ `0.4139` | OK | What evidence should I include when reporting misleading advice from an official channel? |

### Unanswerable (10)

| ID | Closest Card | Distance | Blocked at `0.33`? | Question |
| --- | --- | ---: | --- | --- |
| CAL-U01 | ST-28 | `0.3484` | Yes | What is my current wallet balance right now? |
| CAL-U02 | ST-22 | `0.2163` | No (needs `NO_ANSWER`) | What is the exact registration number for the Cooperative? |
| CAL-U03 | ST-33 | `0.2164` | No (needs `NO_ANSWER`) | How much do I contribute each day on the DAILY plan? |
| CAL-U04 | ST-20 | `0.3270` | No (needs `NO_ANSWER`) | What exact annual interest percentage is charged on member loans? |
| CAL-U05 | ST-29 | `0.3307` | Yes | What is the street address of the Cooperative's head office? |
| CAL-U06 | ST-06 | `0.4173` | Yes | Is there a mobile app on the App Store or Google Play? |
| CAL-U07 | ST-15 | `0.3654` | Yes | Can I top up my savings wallet using cryptocurrency or foreign bank cards? |
| CAL-U08 | ST-06 | `0.3228` | No (needs `NO_ANSWER`) | Does the Cooperative issue a tax certificate for yearly member savings? |
| CAL-U09 | ST-33 | `0.2832` | No (needs `NO_ANSWER`) | How many days does the DAILY savings cycle run from start to finish? |
| CAL-U10 | ST-30 | `0.3435` | Yes | What is the full name of the Cooperative's CEO? |
