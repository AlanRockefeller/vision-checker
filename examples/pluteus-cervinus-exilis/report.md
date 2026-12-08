# Pluteus cervinus (A) vs Pluteus exilis (B)

Reference records scored: A 200 of 281 held, B 60 of 70 held. Each answered with its own record left out, place and date off. Model MycoMap Vision 2026-10-13.4.
Answers made 2026-11-10 to 2026-11-10.
260 of them before Vision's 2026-11-29 confidence changes (single-reference species capped, chances scaled by reference count): don't mix them with newer answers; `collect --rerun` replaces them.
1 scored seed is named in no specimen list, so it keeps seeds.tsv's label (an iNat taxon for `seeds --inat-field`): check it is its DNA name.
A record counts as right when Vision gives its DNA name more confidence than the other name (whatever else it lists). AUC: how well Vision's lean ranks B above A.

| Records | A right | B right | balanced | AUC (95%) |
|---|---|---|---|---|
| All | 173/200 (86%) | 56/60 (93%) | 90% | 0.96 (0.94-0.98) |
| West of -115.0 | 34/60 (57%) | 55/59 (93%) | 75% | 0.88 (0.81-0.93) |
| East of -115.0 | 135/135 (100%) | 0/0 | n/a | n/a |

Everything below is the west side only (119 records).

| Records | A right | B right | balanced | AUC (95%) |
|---|---|---|---|---|
| Without the 2 busiest observers | 30/52 (58%) | 45/48 (94%) | 76% | 0.86 (0.78-0.93) |
| Observers with both species (11) | 16/28 (57%) | 22/23 (96%) | 76% | 0.91 (0.82-0.98) |
| 1 photo | 0/4 (0%) | 5/5 (100%) | 50% | 0.70 (0.25-1.00) |
| 3+ photos | 32/50 (64%) | 43/47 (91%) | 78% | 0.91 (0.84-0.96) |
| Within months 11,12,1,2,3 | 3/12 (25%) | 42/46 (91%) | 58% | 0.69 (0.50-0.87) |
| Within the other months | 31/48 (65%) | 13/13 (100%) | 82% | 0.95 (0.88-0.99) |

Season rule alone (months 11,12,1,2,3 = B): A right 48/60, B right 46/59.

What a call is worth here: Vision leaning A was A 34 of 38 times; leaning B was B 55 of 81 times (ties left out).

## Month found (A / B)

| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2 / 11 | 2 / 3 | 0 / 3 | 5 / 4 | 7 / 1 | 6 / 0 | 4 / 0 | 11 / 0 | 5 / 0 | 10 / 8 | 7 / 14 | 1 / 15 |

## Tree words in notes and habitat fields

| | conifer | hardwood | both | none |
|---|---|---|---|---|
| A | 3 | 10 | 3 | 44 |
| B | 4 | 4 | 9 | 42 |

Keyword matches only (often nearby trees, not the wood it grew on): read the text, `report --show-text`.

## Tagged seeds

| tag | record | reference | A | B | Vision's top name |
|---|---|---|---|---|---|
| Dark cervinus | inat_326251022 | yes | 0.17 | 0.36 | Pluteus exilis |
| Dark cervinus | inat_256061678 | yes | 0.05 | 0.68 | Pluteus exilis |
| Dark cervinus | inat_250031115 | yes | 0.09 | 0.50 | Pluteus exilis |
| Dark cervinus | inat_189684913 | no | 0.06 | 0.56 | Pluteus exilis |
| Dark cervinus | inat_181988841 | no | 0.22 | 0.35 | Pluteus exilis |
| NonDark exilis | inat_333223874 | yes | 0.05 | 0.35 | Pluteus exilis |
| NonDark exilis | inat_311501726 | yes | 0.18 | 0.47 | Pluteus exilis |
| NonDark exilis | inat_188331313 | yes | 0.05 | 0.16 | Pluteus exilis |

## Vision's top name (all reference records)

- A: Pluteus cervinus: 118
- B: Pluteus exilis: 54
- A: Pluteus hongoi: 38
- A: Pluteus exilis: 24
- A: Pluteus petasatus: 11
- A: Pluteus primus: 2
- B: Pluteus primus: 2
- B: Pluteus cervinus: 2
- A: Pluteus sp. 'PNW22': 1
- A: Pluteus arizonicus: 1
- B: Pluteus atromarginatus: 1
- B: Pluteus brunneidiscus: 1

Posted to iNat after the training snapshot (2026-10-13), so never trained on: A 0, B 0.
