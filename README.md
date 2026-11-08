# VS Code Antigravity Manager (`vscode-antigravity-manager`)

Estensione VS Code per esplorare e gestire le **conversazioni** (`brain/`) e i **progetti/workspace** di Google Antigravity.

## Funzionalità Principali

1. **Activity Bar dedicata (`Antigravity Manager`)** con due viste TreeView:
   - **Conversations (Brain)**:
     - Scansiona automaticamente `~/.gemini/antigravity/brain/<conversation-id>`.
     - Estrae il titolo della conversazione dal primo prompt utente (`<USER_REQUEST>`) in `.system_generated/logs/transcript.jsonl`.
     - Elenca gli **Artifacts** (`.md`) e gli **Scratch Files** (`scratch/`) associati alla conversazione.
   - **Projects & Workspaces**:
     - Elenca automaticamente i progetti presenti in `~/.gemini/antigravity/scratch` e qualsiasi cartella progetto registrata dall'utente.
     - Rileva ed espande eventuali customizzazioni di workspace presenti nella cartella `<project-root>/.agents/`.
     - Permette di aprire un progetto nella finestra corrente o in una nuova finestra di VS Code.
2. **Interactive Conversation Webview Panel**:
   - Visualizza l'intera timeline della conversazione (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`).
   - Supporta la risoluzione automatica dei campi troncati (`truncated_fields`) leggendo la riga corrispondente da `transcript_full.jsonl`.
   - Include blocchi espandibili per il **Thinking Process**, le **Tool Calls** e gli output di sistema, oltre a una barra di ricerca/filtro in tempo reale e pulsanti rapidi per aprire gli artefatti nell'editor.
3. **Ricerca Globale (`Antigravity: Search in Conversations & Artifacts`)**:
   - Cerca una parola chiave in tutti i `transcript.jsonl` e nei file artefatto `.md` tramite `QuickPick`.

## Come avviare e testare l'estensione

1. Imposta la cartella `C:\Users\GNTMNL71H\.gemini\antigravity\scratch\vscode-antigravity-manager` come **Workspace attivo** in VS Code / Antigravity IDE.
2. Installa le dipendenze e compila il progetto:
   ```bash
   npm install
   npm run compile
   ```
3. Premi **`F5`** per avviare la finestra **Extension Development Host** con l'estensione caricata.

