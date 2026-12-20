# Ollama Studio

A static web frontend that turns your local Ollama models into an autonomous agent that builds **real files**: Word, PDF, Excel, PowerPoint, ZIP archives, websites, MP4 video, code projects, images/SVG and charts. It plans, executes, verifies its own output, and hands over previews and downloads. It can also hand jobs to specialist sub-agents, search the web, and remember things about you between chats.

Everything runs in your browser. There is no backend, so it works on GitHub Pages.

## Deploy (GitHub Pages, main root)
1. Put every file from this folder at the **root** of the repo, including `.nojekyll`.
2. Repo → Settings → Pages → Source: *Deploy from a branch* → `main` / `/ (root)`.
3. Open `https://<user>.github.io/<repo>/`.
4. After updating files, do one hard refresh (Ctrl+Shift+R). If anything looks stale: Settings → Data → *Reset app cache & reload*.

## Connect Ollama (the guided way)
Open the app. If Ollama isn't connected you get a **setup wizard** instead of a blank screen. It works out *why* it can't connect and shows only what's relevant for your computer (Windows, Mac or Linux):

1. **Install Ollama** (download link / one-line command) and start it.
2. **Allow this website**: one command to copy and paste (Windows also gets a double-click `.bat` file). Then restart Ollama. Ollama only accepts websites you list in `OLLAMA_ORIGINS`.
3. **Download a model** with one click, with a progress bar (no terminal needed).

The page re-checks every few seconds, so it notices the moment you fix something. If your browser asks to allow "local network access", click Allow. Brave: lower Shields for the site. Safari often blocks calls to localhost, so use Chrome, Edge or Firefox.

Using Ollama from a phone or another computer needs a **private** tunnel: Tailscale `serve` (not Funnel) or a Cloudflare Tunnel with `--http-host-header localhost:11434`. Don't expose Ollama publicly: it has no login.

## Models
Settings → Models lists what's installed, lets you switch or delete models, and download new ones (a few recommended starters plus an "Uncensored" group). Pick a model with the **tools** capability for the best file-building results; models without it still work through a text-mode fallback. The starter list is a snapshot (Dec 2026). Check https://ollama.com/search?c=tools for newer models and type any name into the download box.

## Memory, history and your data
- **Memory** (sidebar → Memory): notes the AI sees in every chat. Add, edit, pin, delete or search them. In chat use `/remember …` and `/forget …`; the AI can also save notes itself (switchable).
- **Chats**: search, rename (pencil or double-click the title), delete one or all. Deletes have an **Undo** for a few seconds. Chats autosave while the agent works.
- **Backup / restore** (Settings → Data): one ZIP with chats, memory, files and settings (API keys are left out). Also export/import chats as JSON and workspace files as ZIP, delete everything, or erase the device.
- Data lives in your browser (IndexedDB). The Data tab shows usage and has a *Keep my data permanently* button. Private windows can't store data. Clearing site data erases it, so download a backup now and then.

## Tools
create_document (DOCX/PDF/MD/TXT/HTML), create_spreadsheet (XLSX with formulas / CSV), create_presentation (PPTX, 8 layouts, 5 themes), create_website (multi-page, link-checked, previewed with working navigation), create_video (MP4 via WebCodecs; WebM/MediaRecorder fallback), create_archive, create_code_project, create_image (SVG, or your own image backend), create_chart, write_file, read_file, edit_file, inspect_file, organize_files, search_files, convert_file, run_javascript, run_python (Pyodide), delegate (sub-agents), web_search, web_fetch, memory_save/search/forget, deliver, update_plan.

Every file is re-opened and verified after creation; a self-review pass can re-check the result against your request.

**Sub-agents**: the lead agent can outsource self-contained jobs to a researcher, coder, writer, designer, analyst or reviewer, optionally on a different installed model (Settings → Agent).

**Web access**: Settings → Agent → Web tools. Sites that allow cross-origin reads (Wikipedia, APIs, GitHub raw) work directly. Reading arbitrary pages needs a public CORS proxy, which is **off by default** because it shares the URLs the agent fetches with a third party.

## About "unrestricted"
The app adds no content filters and ships no jailbreak text. What a model will do is decided by the model itself. If you want fewer refusals, pull an uncensored/abliterated variant (listed in Settings → Models). Settings → Agent has a "standing instructions" field for your own rules.

## Notes
- PDF output is Latin-only (built-in fonts). Use DOCX for other scripts.
- Libraries load from a CDN on first use; the service worker caches them afterwards.
- `run_python` runs on the page's main thread, so the first load and heavy scripts can freeze the UI for a moment.
- Image generation: Settings → Images (OpenAI-compatible `/v1/images/generations` or Automatic1111 `/sdapi/v1/txt2img`).
