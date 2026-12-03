<div align="center">
  <img src="assets/omni-icon.png" alt="Omni Story Studio" width="96" height="96" />
  <h1>Omni Story Studio</h1>
  <p>
    <strong>Estúdio desktop em Rust + React para transformar roteiros e prompts em vídeos longos contínuos (MP4) usando o modelo Gemini Omni Flash pela API oficial do Google.</strong>
  </p>
  <p>
    <img src="https://img.shields.io/badge/Rust-tao%20%2B%20wry%20%2B%20Axum-7c3aed?style=flat-square" alt="Rust" />
    <img src="https://img.shields.io/badge/Frontend-React%20%2B%20TypeScript-19191b?style=flat-square" alt="React" />
    <img src="https://img.shields.io/badge/Video-FFmpeg%20%2B%20FFprobe-19191b?style=flat-square" alt="FFmpeg" />
    <img src="https://img.shields.io/badge/API-Gemini%20Omni%201.2%20Flash-4cc38a?style=flat-square" alt="Gemini Omni Flash" />
  </p>
</div>

<p align="center">
  <img src="docs/preview.png" alt="Interface do Omni Story Studio" width="100%" />
</p>

---

## Para que serve o Omni Story Studio?

O **Omni Story Studio** resolve o principal desafio de criar vídeos longos com IA generativa: **transformar um roteiro inteiro em múltiplas cenas coerentes, gerenciar continuidade entre trechos e montar tudo em um único arquivo MP4 pronto para publicação** — sem precisar juntar arquivos manualmente em editores externos.

Em uma interface desktop escura em estilo **estúdio conversacional (chat de IA)**, você:

1. **Cola um roteiro ou descreve a história** e escolhe a duração total desejada (ex.: `40s`, `60s`, `90s`), duração por cena (`5s`–`15s`), proporção (`16:9` ou `9:16`) e resolução (`360p`, `720p`, `1080p`, `4K`).
2. **Anexa imagens de referência** (até 6 na Gemini API) para guiar personagens, figurinos, objetos ou direção de arte.
3. **Deixa o estúdio dividir e produzir cena por cena automaticamente**, usando a operação oficial de extensão (`previous_interaction_id` / contexto dos últimos 10s) e iniciando novas sequências automaticamente quando o limite de `30s` acumulados é atingido.
4. **Edita, reordena, regenera cenas preservando versões anteriores**, ajusta cortes manuais, adiciona textos/legendas compostos por FFmpeg, narração e trilha sonora.
5. **Recebe o vídeo final em MP4 (`H.264` + `AAC` + `yuv420p`)** montado e validado automaticamente com `FFprobe`.

---

## Principais Recursos

- **Executável único nativo em Rust (`omni-story-studio.exe`):** janela desktop frameless (`tao` + `wry` WebView2) com barra de título integrada, tela de abertura animada (`ElectricLogo` + `TechText`), fundo sutil `HalftoneReveal`, banco SQLite (WAL) e servidor Axum embutidos — sem precisar de Python ou Node instalados para rodar.
- **Modo Estúdio (Chat de IA):** envie prompts ou roteiros completos (ex.: `CENA 1 — 0 a 8 segundos ...`), anexe imagens de referência e acompanhe cada cena e o MP4 final direto no fluxo de conversa.
- **Integração oficial com o Google (`gemini-omni-1.2-flash`):** usa a **Interactions API** + **Files API** oficiais (externa ao Google Flow; não usa automação não oficial de navegador nem cookies extraídos).
- **Continuidade e deduplicação automática:** respeita o limite acumulado de `30s` por sequência na Gemini API, faz rollover para nova sequência via vídeo de referência (R2V) ou último quadro + referências, e extrai apenas o trecho novo quando uma extensão devolve vídeo acumulado para nunca duplicar conteúdo na linha do tempo.
- **Fila persistente e recuperação segura:** pausa, retomada, cancelamento com aviso sobre requisições já enviadas, retentativas com espera progressiva para falhas temporárias e retomada após reinício sem duplicar cobranças.
- **Montagem e Exportação MP4 com FFmpeg/FFprobe:** normalização automática de resolução/FPS, cortes manuais por cena, mixagem de narração/trilha com fade-in/fade-out, textos/legendas com animações e relatório de validação `FFprobe`.
- **Modo Demonstração Local explícito:** permite testar todo o fluxo (divisão de cenas, fila, linha do tempo e exportação MP4) localmente com FFmpeg sem chave de API, sempre identificado claramente como demonstração.

---

## Arquitetura

| Camada | Tecnologia | Pasta |
|---|---|---|
| **App Desktop Único (Recomendado)** | Rust (`tao`, `wry`, `axum`, `tokio`, `rusqlite`, `reqwest`) | [`rust-panel/`](rust-panel/) |
| **Interface Web (embutida no `.exe`)** | React 18, TypeScript, Vite, Lucide Icons | [`frontend/`](frontend/) |
| **Back-end Alternativo / Referência** | Python 3.10+, FastAPI, `google-genai` SDK, SQLite WAL | [`backend/`](backend/) |
| **Processamento de Mídia** | FFmpeg & FFprobe | `backend/media.py` & `rust-panel/src/media.rs` |
| **Testes Automatizados** | Pytest (locais/simulados separados dos testes reais) | [`tests/`](tests/) |

---

## Como Usar

### Opção 1 — Baixar o executável pronto (Windows)
Baixe o **`omni-story-studio.exe`** na aba **[Releases](../../releases)** deste repositório e execute com duplo clique.

### Opção 2 — Compilar o executável único em Rust a partir do código-fonte

**Pré-requisitos:** Node.js 18+, Rust (`stable-x86_64-pc-windows-msvc`) e FFmpeg/FFprobe no `PATH`.

```powershell
# 1. Compilar a interface React
cd frontend
npm install
npm run build
cd ..

# 2. Compilar o executável único em Rust (embute o front-end e o ícone)
cd rust-panel
cargo build --release
# Executável gerado em: rust-panel\target\release\omni-story-studio.exe
```

### Opção 3 — Rodar via Python (FastAPI + Worker)

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
copy .env.example .env
uvicorn backend.app:app --host 127.0.0.1 --port 8000
```

---

## Configurando a API Oficial do Google

1. Crie uma chave de API no [Google AI Studio](https://aistudio.google.com/apikey).
2. Ative o **Faturamento (Paid Tier / Pay-as-you-go)** no projeto em <https://ai.dev/rate-limit> — o modelo de vídeo `gemini-omni-1.2-flash` possui cota `0` no plano gratuito (*Free Tier*).
3. Cole a chave na aba **Configurações** do app (ou em um arquivo `.env` local; nunca compartilhe sua chave).

> **Instalando FFmpeg e FFprobe no Windows:**
> ```powershell
> winget install Gyan.FFmpeg
> ```

---

## Limitações Documentadas da Integração

- **Externo ao Google Flow:** não acessa projetos existentes dentro do Google Flow.
- **Continuidade probabilística:** o modelo preserva contexto visual, mas não garante personagens ou cenários 100% idênticos entre todas as cenas.
- **Limite de sequência:** extensões na Gemini API suportam `3s`–`10s` por turno até `30s` acumulados por sequência; acima disso o app inicia automaticamente uma nova sequência (R2V ou último quadro) com aviso explícito.
- **Restrições regionais:** o envio de vídeos para edição, extensão ou vídeo de referência não é suportado pela API do Google no EEE, Suíça, Reino Unido e alguns estados dos EUA.

---

## Testes

```bash
# Testes locais/simulados (inclui validação real de FFmpeg/FFprobe e exportação MP4)
pytest tests/test_studio.py -v

# Teste real com a API do Google (requer GEMINI_API_KEY + Paid Tier)
OMNI_RUN_REAL_TESTS=1 pytest tests/test_real_gemini.py -v
```

---

## Exemplos de Roteiro

Veja os exemplos sem credenciais em [`examples/`](examples/):
- [`examples/roteiro_curta.md`](examples/roteiro_curta.md)
- [`examples/roteiro_documentario.txt`](examples/roteiro_documentario.txt)
