# Ollama Studio

A premium, static web frontend that turns your local Ollama models into an autonomous agent that builds **real files**: Word, PDF, Excel, PowerPoint, ZIP archives, full code projects, images/SVG, charts. It plans, executes, verifies its own output, and hands over previews and downloads.

Everything runs in your browser. There is no backend, so it works on GitHub Pages.

## Deploy (GitHub Pages, main root)
1. Put every file from this folder at the **root** of the repo, including `.nojekyll`.
2. Repo → Settings → Pages → Source: *Deploy from a branch* → `main` / `/ (root)`.
3. Open `https://<user>.github.io/<repo>/`.

## Connect Ollama
The browser must be allowed to call Ollama. Start it with your site's origin allowed:

    # macOS / Linux
    OLLAMA_ORIGINS="https://<user>.github.io" ollama serve
    # Windows (PowerShell), then restart Ollama
    setx OLLAMA_ORIGINS "https://<user>.github.io"

Settings → Connection shows the exact commands for your URL. An HTTPS page can call `http://localhost:11434`. For a phone, expose Ollama over an HTTPS tunnel (Tailscale Funnel or Cloudflare Tunnel) and paste that URL in Settings.

## Models
Use a model with the **tools** capability (e.g. `qwen2.5`, `qwen3`, `llama3.1`, `mistral-nemo`) for native tool calling. Models without it still work through an automatic text-mode fallback (`<tool_call>` blocks), with malformed JSON repaired or re-requested. Larger models are noticeably more reliable at multi-step work.

## About "unrestricted"
The app adds no content filters and ships no jailbreak text. Its default system prompt tells the model to follow your instructions directly. What a model will do is decided by the model itself: pull an uncensored or abliterated variant if you want that. Settings → Agent also has a "standing instructions" field.

## Tools
create_document (DOCX/PDF/MD/TXT/HTML), create_spreadsheet (XLSX with computed formulas / CSV), create_presentation (PPTX, 8 layouts, 5 themes), create_archive, create_code_project, write_file, create_image (SVG, or via your own image backend), create_chart, read_file, edit_file, inspect_file, organize_files, search_files, convert_file, run_javascript, run_python (Pyodide, ~10 MB first load), deliver, update_plan.

Every file is re-opened and verified after creation; a self-review pass can re-check the result against your request.

## Image generation
Settings → Images: OpenAI-compatible `/v1/images/generations` or Automatic1111 `/sdapi/v1/txt2img` endpoints.

## Notes
- PDF output is Latin-only (built-in fonts). Use DOCX for other scripts.
- Libraries load from a CDN on first use; the service worker caches them afterwards.
- Files live in your browser (IndexedDB). Download what you want to keep.
