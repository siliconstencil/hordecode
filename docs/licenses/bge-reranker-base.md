# bge-reranker-base

The opt-in memory reranker (`memory.rerank`) uses this model. It is not part of any Hordecode package:
it is downloaded to the local cache on the machine of a user who enables the option.

- Model: `BAAI/bge-reranker-base` (revision `2cfc18c9415c912f9d8155881c133215df768a70`). The model card
  declares `license: mit` and states that the released models can be used commercially free of charge.
  License text: https://github.com/FlagOpen/FlagEmbedding/blob/master/LICENSE
- Downloaded files: `Xenova/bge-reranker-base`, revision `280bcc27a84e0b898c251e06fddb25171bd9b101`, an
  int8 ONNX export that names `BAAI/bge-reranker-base` as its base model. Its model card has no license
  field or license text of its own.

| file | bytes | sha256 |
| --- | --- | --- |
| `onnx/model_quantized.onnx` | 279301077 | `dd98f3e67837d23210a6b7550c08cced4f61845b940ac45be3565840a10f3244` |
| `tokenizer.json` | 17098079 | `48564c5c7d3fa64d85d95e65414a542385f88b0f128fd8d4163fd7a57f2be05c` |
