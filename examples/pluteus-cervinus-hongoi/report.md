# Pluteus cervinus (A) vs Pluteus hongoi (B)

Reference records scored: A 215 of 281 held, B 278 of 349 held. Each answered with its own record left out, place and date off. Model MycoMap Vision 2026-10-13.4.
Answers made 2026-11-10 to 2026-11-10.
493 of them before Vision's 2026-11-29 confidence changes (single-reference species capped, chances scaled by reference count): don't mix them with newer answers; `collect --rerun` replaces them.
9 scored seeds are named in no specimen list, so they keep seeds.tsv's label (an iNat taxon for `seeds --inat-field`): check it is their DNA name.
A record counts as right when Vision gives its DNA name more confidence than the other name (whatever else it lists). AUC: how well Vision's lean ranks B above A.

| Records | A right | B right | balanced | AUC (95%) |
|---|---|---|---|---|
| All | 167/215 (78%) | 246/278 (88%) | 83% | 0.92 (0.89-0.94) |
| West of -115.0 | 57/61 (93%) | 5/12 (42%) | 68% | 0.90 (0.81-0.97) |
| East of -115.0 | 106/149 (71%) | 228/251 (91%) | 81% | 0.91 (0.87-0.94) |

Everything below is the east side only (400 records).

| Records | A right | B right | balanced | AUC (95%) |
|---|---|---|---|---|
| Without the 2 busiest observers | 91/128 (71%) | 177/198 (89%) | 80% | 0.91 (0.87-0.94) |
| Observers with both species (31) | 87/123 (71%) | 155/165 (94%) | 82% | 0.91 (0.88-0.95) |
| 1 photo | 8/11 (73%) | 16/18 (89%) | 81% | 0.80 (0.60-0.96) |
| 3+ photos | 72/95 (76%) | 131/148 (89%) | 82% | 0.92 (0.88-0.95) |
| Within months 6,7,8,9 | 43/62 (69%) | 140/150 (93%) | 81% | 0.90 (0.86-0.94) |
| Within the other months | 63/87 (72%) | 88/101 (87%) | 80% | 0.90 (0.86-0.94) |

Season rule alone (months 6,7,8,9 = B): A right 87/149, B right 150/251.

What a call is worth here: Vision leaning A was A 106 of 129 times; leaning B was B 228 of 271 times (ties left out).

## Month found (A / B)

| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 0 / 2 | 0 / 0 | 0 / 3 | 12 / 10 | 42 / 25 | 15 / 26 | 15 / 24 | 11 / 45 | 21 / 55 | 31 / 48 | 2 / 10 | 0 / 3 |

## Tree words in notes and habitat fields

| | conifer | hardwood | both | none |
|---|---|---|---|---|
| A | 1 | 11 | 2 | 135 |
| B | 4 | 23 | 2 | 222 |

Keyword matches only (often nearby trees, not the wood it grew on): read the text, `report --show-text`.

## Vision's top name (all reference records)

- B: Pluteus hongoi: 226
- A: Pluteus cervinus: 125
- A: Pluteus hongoi: 42
- A: Pluteus exilis: 24
- B: Pluteus cervinus: 23
- B: Pluteus petasatus: 17
- A: Pluteus petasatus: 14
- B: Pluteus exilis: 3
- A: Pluteus primus: 2
- B: Pluteus rangifer: 2
- B: Pluteus septocystidiatus: 2
- B: Pluteus hibbettii: 2

Posted to iNat after the training snapshot (2026-10-13), so never trained on: A 0, B 0.
