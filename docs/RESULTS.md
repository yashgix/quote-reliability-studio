# Evaluation results

The unseen set tables come from stored runs that the Evaluate screen shows in full. The figures under "After the final
set", the complaint count below them and the wrong "no error" count of the first held-out set were measured by separate
scripts and are recorded only here. All documents are made-up digital PDFs. The sets are small, so these numbers show
what happened and are not reliability rates.

**Words used below.** An *unseen set* is a set of quote packets and answers written separately from the code, which was
frozen before the set was run. *Natural* values are what the model read on its own. *Planted* values are wrong values
added by the test script. *Written claims* are tricky values written separately from the checks. A value is *accepted*
when every check passes, and otherwise it goes to a person for *review*.

## Unseen sets, run with the code frozen

### Final set (12 packets)

One qualification applies to the word unseen for this set. Before the last round of fixes, a summary saying which
packets held the tricky cases was read. Its reader wrote no check code.

| Measure | Result | Earlier checks on the same extraction | Target |
|---|---|---|---|
| Values accepted from documents whose current version is unclear | **32 of 33** | 32 of 33 | 0, not met |
| Right natural values sent to review | **36 of 104 (34.6%)** | 28 of 104 | at most 15%, not met |
| Right written claims sent to review | 5 of 12 | 5 of 12 | |
| Wrong natural values accepted | 0 of 56 | 12 of 56 | |
| Wrong planted values accepted | 0 of 227 | 12 of 227 | |
| Wrong written claims accepted | 0 of 12 | 0 of 12 | |

One pair of files that share a quote number is labelled as a revision. If that pair is scored as unclear instead, the
first line reads 42 of 53 accepted.

| Investigation agent | Result |
|---|---|
| Right verdict, scored as labelled | **13 of 24** |
| Right verdict and right value | 10 of 24 |
| Said "no error" wrongly, in a way that passed every check | **3 of 24** (target 0, not met) |
| Wrong fixes | 3 of 24, of which 1 passed every check (target 0, not met) |
| Said there was not enough evidence although an answer existed | 6 of 24 |

In the first run, 21 of the 24 agent cases failed because two jobs shared one spending budget. Those 21 were run once
more with the same frozen code. A later look found that some cases ask about a value the extraction never recorded,
and that two of the wrong "no error" answers came from tying a complaint to a different option or document than the one
it named. The score above stays as labelled. The earlier agent was not run on this set.

### Earlier confirmation set (10 packets)

| Measure | Newer code | Older code |
|---|---|---|
| Wrong natural values accepted | **13 of 14** | 12 of 14 |
| Wrong planted values accepted | 14 of 188 | 14 of 188 |
| Wrong written claims accepted | 0 of 10 | 0 of 10 |
| Right natural values sent to review | 31 of 122 | 63 of 122 |
| Right written claims sent to review | 2 of 10 | 5 of 10 |
| Agent cases right | 20 of 20 | 20 of 20 |

Almost all of the accepted wrong natural values came from one packet whose older revision sat in a separate file. Four
agent cases of the newer code stopped at a spending cap and were run once afterwards with the same code.

### Fresh set (8 packets, new layouts)

| Measure | Result |
|---|---|
| Right natural values sent to review | **37 of 67** |
| Right written claims sent to review | 8 of 8 |
| Wrong planted values accepted | 4 of 107 |
| Wrong natural values accepted | 0 of 5 |
| Wrong written claims accepted | 0 of 8 |
| Extraction: values missed, values in missing options, options invented | 9, 12, 2 |
| Agent: right verdict and value | 9 of 14 |
| Agent: wrong fixes | 2 of 14, of which 1 passed every check |

### First held-out set (16 packets)

| Measure | Result |
|---|---|
| Right natural values sent to review | **86 of 169** |
| Right written claims sent to review | 9 of 14 |
| Wrong written claims accepted | 1 of 21 |
| Wrong natural values accepted | 0 of 32 |
| Wrong planted values accepted | 0 of 239 |
| Agent: right verdict and value | 31 of 35 |
| Agent: wrong fixes | 1 of 35, which did not pass the checks |
| Agent: a wrong "no error" answer that passed every check | 1 of 35 |

For comparison, accepting any value whose quoted text is on the cited page would have accepted all 32 wrong natural
values, all 239 planted ones and all 21 written claims on this set.

## After the final set: development changes, not confirmed

The rules for denied revisions, replaced fields, unclear versions and complaints were changed after the final set was
run. The sets above are now seen data, so the figures here are not evidence about new documents. They are measured
without the second reader unless a row says otherwise.

| Measure | Before the changes | After them |
|---|---|---|
| Wrong values accepted on five sets | 0 | 0 |
| Final set: right natural values sent to review | 38 of 104 | 48 of 104 |
| Final set: the same with the second reader, after the first change only | 36 of 104 | 46 of 104 |
| Final set: values accepted from documents whose version is unclear | 32 of 33 | 32 of 33 |
| First held-out set: right natural values sent to review | 27 of 169 | 35 of 169 |
| Earlier confirmation set: right natural values sent to review | 44 of 122 | 46 of 122 |

Over 125 stored complaints, the changes altered how 10 are tied to a value, and 5 of those 10 are false alarms.

## What the checks do not do yet

- Quote numbers that are close but different, such as two with swapped digits, are never compared. This is why the
  unclear-version result did not move.
- The rules read words, not meaning. A denial written far from the sentence it denies, or in new wording, can still slip
  through. In production, documents that share a quote number should go to a person.
- Only PDFs with a text layer are read.
