# Dataset Sources and Attribution

The committed benchmark subset under `data/tasks/` combines records from four
public datasets. The frozen responses under `data/pregen/` were generated for
402Pilot from those task records. Upstream dataset terms continue to apply to
the corresponding source material and are not replaced by the repository's
project license.

| Source | Use in 402Pilot | Upstream terms |
| --- | --- | --- |
| [HumanEval](https://github.com/openai/human-eval) | Coding tasks (`T1`) | MIT License |
| [HotpotQA](https://hotpotqa.github.io/) | Multi-hop QA tasks and supplied passages (`T2`) | CC BY-SA 4.0 |
| [TriviaQA](https://github.com/mandarjoshi90/triviaqa) | Closed-form web QA (`T3a`) | Apache License 2.0 |
| [OpenAssistant OASST1](https://huggingface.co/datasets/OpenAssistant/oasst1) | Open-ended prompts (`T3b`) | Apache License 2.0 |

Task records retain source identifiers in their `task_id` or `metadata` fields.
402Pilot publishes a deterministic benchmark subset rather than the complete
upstream datasets. Users redistributing or modifying these records should review
the linked upstream licenses and preserve required notices and attribution.
