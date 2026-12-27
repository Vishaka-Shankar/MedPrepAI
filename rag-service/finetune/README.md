# Fine-tuning `medprep-tutor`, MedPrep AI's own model

The AI tutor runs on **Ollama** on our own Mac. No hosted AI service such as Groq is used.
`medprep-tutor` is **Llama 3.2 3B Instruct fine-tuned by us** on question-and-answer examples made
from the six STBB textbooks (Biology, Chemistry, Physics, classes IX and X), spread over every MDCAT syllabus topic.

## What fine-tuning does here (for the defence)

- **We don't train an LLM from scratch.** That needs millions of documents and weeks of GPU time. We take a small open model (3 billion parameters) and **adapt** it to our task: *supervised fine-tuning with LoRA*.
- **LoRA (Low-Rank Adaptation):** the base model's weights stay frozen. Small extra matrices (rank 16, about 1% of the parameters) are trained and then merged in. This fits a free Colab GPU in about 30 minutes.
- **What the model learns** is exactly the tutor's job in `app/answer.py`:
  - answer an MDCAT question **only** from the numbered textbook passages;
  - cite the right passage as `[n]` after every sentence, ignoring unrelated passages;
  - reply *"The syllabus material I found does not answer this question."* when no passage covers it;
  - write plain, short, simple English.
- **Fine-tuning and RAG work together.** Retrieval still finds the textbook pages for every question. Fine-tuning teaches the model to use them the way MedPrep AI needs, and the facts still come from the books with a page citation. A fine-tuned model without RAG would still invent facts and could not cite pages.

## The pipeline

| Step | Where | Command | Time |
|---|---|---|---|
| 1. Export textbook chunks | Mac | `python -m finetune.export_chunks` | 1 min |
| 2. Generate MDCAT Q&A | Mac (Ollama) | `python -m finetune.generate_qa` | about 1-1.5 h |
| 3. Build training conversations | Mac | `python -m finetune.build_dataset` | seconds |
| 4. Fine-tune with LoRA, export GGUF | Google Colab (free T4 GPU) | `MedPrep_finetune_colab.ipynb` | about 45-60 min |
| 5. Load into Ollama | Mac | `ollama create medprep-tutor -f Modelfile` | 1 min |
| 6. Compare before and after | Mac (Ollama) | `python -m finetune.evaluate` | about 30-40 min |

All generated files go to `data/finetune/`, which is git-ignored, like the rest of `data/`.

### 0. Once: install Ollama and the models

1. Install Ollama from <https://ollama.com/download> (the Mac app) and open it.
2. In Terminal:
   ```bash
   ollama pull llama3.2:3b    # the base model we fine-tune (and the "before" in the comparison), 2 GB
   ollama pull llama3.1:8b    # writes the training Q&A in step 2 (better questions than the 3B), 4.9 GB
   ```

Until `medprep-tutor` exists, the app can already run on the base model: set `OLLAMA_MODEL=llama3.2:3b` in `.env`.

### 1-3. Make the dataset (on the Mac)

```bash
cd ~/Downloads/MedPrepAI-main/rag-service
source .venv/bin/activate
python -m finetune.export_chunks
python -m finetune.generate_qa --limit 20      # a quick trial: look at data/finetune/qa.jsonl
python -m finetune.generate_qa                 # the full run (500 chunks); Ctrl+C is safe, run again to continue
python -m finetune.build_dataset
```

- **Export** keeps only real textbook chunks of 300+ characters, with their subject and syllabus topic. It leaves out end-of-chapter exercise pages (MCQs, short and long questions) and OCR noise (pages where under 35% of the tokens are ordinary words). In the first trial, questions made from exercise pages had wrong answers, because the generator read the MCQ options as facts.
- **Generate** spreads 500 chunks evenly over the syllabus topics, round robin, so small topics get questions too. Chunks without a topic tag are spread over the 12 books instead (about 42 chunks from each). For each chunk, `llama3.1:8b` writes 2 questions with answers, as JSON. A pair is **thrown away** if:
  - its answer's important words are not at least 70% from the chunk (the model added its own facts);
  - it says "the passage" or "according to the text";
  - it uses Markdown or LaTeX;
  - it is too short or too long, or it repeats an earlier question;
  - it fails the answer check: `llama3.1:8b` reads the passage, the question and the answer again and says whether the passage really says that.
  The script prints how many were thrown away and why.
- **Build** puts each Q&A into the **exact `/answer` prompt**: the same system rules and the passage, plus 1-3 unrelated passages from the same subject (another book, or the same book at least 15 pages away), numbered and shuffled. The answer gets `[n]` for the right passage. About 15% of examples leave the right passage out, and their answer is "The syllabus material I found does not answer this question." Those get passages from other subjects only, so none of them can answer the question by accident. The split is **by passage**: 80% train, 10% validation, 10% test. Test questions therefore come from pages the model never saw.

### 4. Fine-tune on Google Colab

1. Open <https://colab.research.google.com> → **File → Upload notebook** → `rag-service/finetune/MedPrep_finetune_colab.ipynb`.
2. **Runtime → Change runtime type → T4 GPU**, then **Runtime → Run all**.
3. When asked, upload `data/finetune/train.jsonl` and `data/finetune/val.jsonl`.
4. At the end, allow Google Drive. The notebook saves three files to `My Drive/MedPrepAI/`:
   - `medprep-tutor.Q4_K_M.gguf` (about 2 GB): the model;
   - `medprep_lora.zip`: the adapter alone, as a backup;
   - `loss_curve.png`: the training and validation loss, for the report.

The settings are LoRA rank 16 on all attention and MLP layers, 2 epochs, learning rate 2e-4, and 8 conversations per step. The loss is computed only on the tutor's answers, not on the rules and passages.

### 5. Load the model into Ollama

Download `medprep-tutor.Q4_K_M.gguf` from Drive into **this folder** (`rag-service/finetune/`), then:

```bash
cd ~/Downloads/MedPrepAI-main/rag-service/finetune
ollama create medprep-tutor -f Modelfile
ollama run medprep-tutor "What is osmosis?"     # quick check; Ctrl+D to leave
```

`Modelfile` uses Ollama's Llama 3 chat format, the same text the model was trained on, with temperature 0.2. Then set `OLLAMA_MODEL=medprep-tutor` in `.env` and restart the rag-service. The `.gguf` file is git-ignored because it is too big for GitHub; keep it on Drive.

### 6. Compare before and after

```bash
python -m finetune.evaluate             # llama3.2:3b vs medprep-tutor on 120 test questions
```

It writes `data/finetune/eval_report.md`, a table to put in the report, and `eval_outputs.jsonl`, with every answer side by side. Both models get the same rules and passages as the live tutor. The table reports:
- **Answers when it should:** the right passage was there and the model answered.
- **Cites the right passage:** it cited `[n]` for the passage the question came from.
- **Invalid citations:** it cited a passage number that doesn't exist (lower is better).
- **Overlap with the reference answer:** word F1.
- **Grounded in the passage:** the share of the answer's important words found in the right passage.
- **Says "not covered" correctly:** on the questions whose passage was left out.
- **Plain text,** and **seconds per answer** on the Mac.

## Files

| File | Role |
|---|---|
| `common.py` | Paths, JSON Lines helpers, one Ollama call, the grounding score |
| `export_chunks.py` | Step 1 |
| `generate_qa.py` | Step 2 (topic sampling, the generator prompt, the quality checks) |
| `build_dataset.py` | Step 3 (the `/answer` prompt format, citations, not-covered examples, the split) |
| `MedPrep_finetune_colab.ipynb` | Step 4 (Unsloth + LoRA on Llama 3.2 3B Instruct, GGUF export) |
| `Modelfile` | Step 5 |
| `evaluate.py` | Step 6 |

Tests: `tests/test_finetune.py` covers every rule above without Ollama or a database. They test topic sampling, the reasons a pair is thrown away, the citation format, the split keeping test passages out of training, the prompt being identical to `/answer`, and the evaluation measures.

## Limits (say them before you're asked)

- The training Q&A is **written by a model** (`llama3.1:8b`, locally). The grounding filter removes answers with outside facts, but some questions will be shallow. Reading 30-50 of them in `qa.jsonl` before training is worth it.
- A 3B model is small: answers are shorter and simpler than a hosted 70B model's. In exchange, it runs on a laptop, costs nothing per question, and keeps students' questions on our machine.
- On a 16 GB Mac, the first question after a while takes a few seconds longer while Ollama loads the model.
