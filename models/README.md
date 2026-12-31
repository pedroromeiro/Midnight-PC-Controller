Modelos usados no próprio computador, sem enviar áudio para fora.

- Palavra de ativação: `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` (Apache 2.0), do projeto
  [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models). `scores.json` traz as pontuações do
  `bpe.model` original, usadas para dividir qualquer palavra nos pedaços de `tokens.txt`.
- Fim da fala: `silero_vad.onnx` (MIT), do projeto [Silero VAD](https://github.com/snakers4/silero-vad).
