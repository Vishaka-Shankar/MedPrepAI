"""Fine-tuning MedPrep AI's own tutor model (medprep-tutor) on the MDCAT textbooks.

Steps (see finetune/README.md):
  1. python -m finetune.export_chunks    textbook chunks from MongoDB -> data/finetune/chunks.jsonl
  2. python -m finetune.generate_qa      Ollama writes MDCAT Q&A from each chunk -> qa.jsonl
  3. python -m finetune.build_dataset    Q&A in the /answer prompt format -> train/val/test.jsonl
  4. Colab notebook (MedPrep_finetune_colab.ipynb): LoRA fine-tune, export GGUF
  5. ollama create medprep-tutor -f finetune/Modelfile
  6. python -m finetune.evaluate         base model vs medprep-tutor on test.jsonl
"""
