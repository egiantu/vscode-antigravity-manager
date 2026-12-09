# VS Code Antigravity Manager (`vscode-antigravity-manager`)

Estensione per Visual Studio Code e Antigravity IDE progettata per esplorare, ispezionare, spostare, trapiantare ed eliminare i **Progetti** e le **Conversazioni** di **Google Antigravity (AGY)**.

---

## ✨ Funzionalità Principali

1. **Vista Unificata `Projects & Conversations` nella Activity Bar**:
   - **Progetti con conteggio tra parentesi `(N)`**: Legge automaticamente le definizioni ufficiali dei progetti da `~/.gemini/config/projects/*.json` (es. `backend-service (16)`, `legacy-core (8)`, `web-portal (3)`) e raggruppa sotto ciascun progetto tutte le sue conversazioni ordinate per ultimo aggiornamento.
   - **Conversazioni Standalone (`Conversations (N)`) e Archivio (`Untitled Conversations (N)`)**: Le conversazioni non associate a un progetto (`outside-of-project`) sono raggruppate in fondo alla vista, separando quelle con titolo ufficiale da quelle non titolate.
   - **Ispezione profonda di ogni Conversazione**: Espandendo una conversazione è possibile accedere direttamente a:
     - 📖 **Open Conversation Viewer** (con il numero totale di step tra parentesi)
     - 📄 **Artifacts `(N)`**: tutti i documenti `.md` e media generati in `brain/<conversation-id>/`
     - 🧪 **Scratch Files `(N)`**: script e file temporanei creati in `brain/<conversation-id>/scratch/`
     - 🤖 **Subagents `(N) · 🪙 <token>`**: sotto-conversazioni invocate tramite `invoke_subagent`, con il totale dei token consumati sia sul gruppo sia su ciascun subagente
   - **Customizzazioni `.agents Customizations (N)`**: Rileva automaticamente regole (`AGENTS.md`, `GEMINI.md`, `rules/*.md`) e `SKILL.md` (fino a 2 livelli) su tutte le cartelle (`folderUris`) associate a ciascun progetto, supportando `.agents/`, `.agent/`, `_agents/` e `_agent/`.
2. **Secondo Pannello ad Albero Inverso `Artifacts & Resources`**:
   - Posizionato subito sotto `Projects & Conversations`, aggrega trasversalmente le risorse di tutti i progetti in cinque categorie radice:
     - 📄 **Artifacts `(N)`**: tutti gli artefatti di tutti i progetti, con indicazione immediata del progetto e della conversazione (`📁 <progetto> · 🕒 <età> · 💬 <chat>`).
     - 🧪 **Scratch Files `(N)`**: tutti i file temporanei in `brain/<cid>/scratch/` di tutti i progetti.
     - 🤖 **Subagents `(N) · 🪙 <token>`**: tutte le esecuzioni di subagenti, con progetto associato, conversazione madre ed espansione completa.
     - ⚙️ **`.agents` Customizations `(N)`**: tutte le regole e skill di tutti i progetti (scansionate su tutte le `folderUris` del progetto) più una cartella dedicata **`Global (~/.gemini)`** (con icona viola distinta dal blu dei progetti) per le regole e skill globali utente (`~/.gemini/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.gemini/config/`).
     - 🗄️ **Backups `(N)`**: tutti gli snapshot salvati in `~/.gemini/antigravity/backups/`, espandibili per leggere i file salvati (`manifest.json`, `.pbtxt`, `brain/...`), apribili in Esplora File o eliminabili con conferma.
   - **Doppio ordinamento/raggruppamento dalla barra del pannello**: commuta con un clic tra **Lista ordinata per data** (con `📁 Progetto` e `💬 Chat` a fianco) e **Raggruppa per Progetto** (`Group by Project`).
   - **Navigazione rapida verso Conversazione e Progetto**: da ogni Artifact/Scratch/Risorsa è possibile aprire direttamente il **Conversation Viewer** della chat madre o la cartella del **Progetto** di appartenenza (finestra corrente o nuova finestra).
3. **Spostamento e Trapianto Conversazioni tra Progetti (`Move / Transplant Conversation`)**:
   - **Modalità 1 — Spostamento diretto (`Riassegna Progetto`)**: Riassegna istantaneamente la conversazione a un altro progetto (o a `Outside of Project`), aggiornando:
     - `~/.gemini/antigravity/conversation_summaries.db` (tabelle `conversation_summaries` e `conversations_fts`),
     - `~/.gemini/antigravity/agyhub_summaries_proto.pb` (con ricalcolo delle lunghezze varint Protobuf del submessage workspace),
     - `~/.gemini/antigravity/conversations/<cid>.db` (tabella `trajectory_metadata_blob`),
     - `~/.gemini/antigravity/antigravity_manager_overrides.json`.
     > **Nota sulla UI nativa di Antigravity**: Poiché la sidebar nativa di Antigravity mantiene in cache la lista iniziale nel workbench, dopo lo spostamento diretto basta cliccare una volta sulla conversazione nella sidebar di Antigravity affinché ricarichi la traiettoria (`LoadTrajectory`) e si sposti visivamente sotto il nuovo progetto.
   - **Modalità 2 — Trapianto completo in una Conversazione Sentinella (`stile transplant_chat.py`)**: Copia le 5 tabelle SQLite della traiettoria (`steps`, `gen_metadata`, `executor_metadata`, `parent_references`, `battle_mode_infos`) da `<src>.db` a `<dst>.db`, clona l'intera cartella `brain/<src>/` in `brain/<dst>/`, aggiorna il titolo in `annotations/<dst>.pbtxt` e permette opzionalmente di rimuovere la conversazione sorgente.
4. **Eliminazione Conversazioni e Progetti Vuoti con Popup Modale e Backup Automatico (`Delete Conversation` / `Delete Empty Project`)**:
   - **Conversazioni**: Mostra un popup modale di conferma con il riepilogo di ID, progetto, step, artefatti ed eventuali subagenti figli, permettendo di scegliere tra **`Elimina (con Backup)`** ed **`Elimina definitivamente (senza Backup)`** (`conversations/<cid>.db`, `annotations/<cid>.pbtxt` e `brain/<cid>/`).
   - **Progetti Vuoti (`0` conversazioni)**: Sui soli progetti privi di conversazioni e subagenti mostra l'azione **`Delete Empty Project...`** (icona cestino inline, menu contestuale e Command Palette). L'eliminazione rimuove `~/.gemini/config/projects/<uuid>.json`, eventuali cartelle interne dedicate sotto `~/.gemini/antigravity/projects/` (senza **mai** toccare le cartelle dei repository Git esterni dell'utente) e ripulisce eventuali riferimenti orfani in `conversation_summaries.db`, `agyhub_summaries_proto.pb` e `antigravity_manager_overrides.json`, con opzione di backup preventivo in `~/.gemini/antigravity/backups/`.
5. **Sistema di Backup Pulito (`~/.gemini/antigravity/backups/`) e Pulizia Legacy**:
   - Prima di ogni eliminazione (conversazione o progetto vuoto), spostamento o trapianto, l'estensione salva uno snapshot completo con `manifest.json` in `~/.gemini/antigravity/backups/<YYYYMMDD_HHMMSS>_<op>_<id>/`, evitando di lasciare file `.db.backup_*` dentro `conversations/` o `brain/`.
   - Include il comando **`Antigravity: Clean Up Legacy Backup Files (.backup_*)`** per individuare e rimuovere con conferma i vecchi file `.db.backup_*` e le cartelle `*_backup_*` generati in passato da `transplant_chat.py`.
6. **Icone Tematiche Colorate, Indicatori Temporali e Consumo Token**:
   - Icone colorate tramite `vscode.ThemeColor` (`charts.blue` per progetti/artifacts, `charts.yellow` per conversazioni/customizations, `charts.purple` per subagents, `charts.orange` per viewer/archivio, `charts.green` per scratch).
   - **Tempo di ultimo aggiornamento e Token consumati**: Accanto a ogni conversazione vengono mostrati il tempo trascorso e il totale compatto dei token consumati (`🕒 2d · 🪙 14.6k`), calcolato sommando `input_tokens`, `cache_read_tokens` e `output_tokens` da `transcript.jsonl` (inclusi gli eventuali subagenti per le chat principali, e separatamente per ogni subagente). Nel tooltip è disponibile il dettaglio completo (`in`, `cache`, `out`, totale con subagenti), mentre nel **Conversation Viewer** il timestamp è evidenziato in **giallo** (`#eab308` / `--vscode-charts-yellow`).
7. **Pannello Interattivo `Conversation Viewer` (Webview) e Ricerca Full-Text Globale**:
   - Visualizza l'intera timeline (`USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC`) risolvendo automaticamente `truncated_fields` da `transcript_full.jsonl`, con filtro in tempo reale e ricerca globale su tutti i `transcript.jsonl` e `.md`.

---

## 🗄️ Architettura dello Storage di Google Antigravity su Disco

| Percorso | Formato | Contenuto e Ruolo |
| :--- | :--- | :--- |
| `~/.gemini/config/projects/<project-uuid>.json` | JSON | Definisce ciascun progetto registrato (`id`, `name`) e l'elenco delle risorse in `projectResources.resources[]` (`folderUri` o `gitFolder.folderUri`). Il file `outside-of-project.json` rappresenta il contenitore per le conversazioni fuori progetto. |
| `~/.gemini/antigravity/projects/<project-slug>/` | Directory | Eventuale directory di workspace interna creata da Antigravity per i progetti gestiti (distinta dalle cartelle dei repository esterni dell'utente). |
| `~/.gemini/antigravity/annotations/<cid>.pbtxt` | Protobuf Text | Contiene il titolo ufficiale mostrato nella sidebar (`title: "..."`) e il timestamp `last_user_view_time: {seconds: ...}`. |
| `~/.gemini/antigravity/agyhub_summaries_proto.pb` | Protobuf Binario | Mappa `conversation_id -> Record` contenente il titolo, il `project_id` (`<project-uuid>` o `outside-of-project`), i timestamp Protobuf e gli URI del workspace (`file:///...`). |
| `~/.gemini/antigravity/conversation_summaries.db` | SQLite / Protobuf | Database di fallback utilizzato insieme a `agyhub_summaries_proto.pb` per risolvere l'associazione `conversation_id -> project_id`. |
| `~/.gemini/antigravity/conversations/<cid>.db` | SQLite | Database locale della traiettoria della conversazione (tabelle `steps`, `gen_metadata`, `executor_metadata`, `parent_references`, `battle_mode_infos`). |
| `~/.gemini/antigravity/brain/<cid>/` | Directory | Contiene gli **Artifacts** (`.md`), la sottocartella `scratch/` e i log JSONL in `.system_generated/logs/transcript.jsonl` e `transcript_full.jsonl`. |
| `~/.gemini/antigravity/backups/` | Directory | Cartella creata dall'estensione per conservare in modo ordinato i backup di sicurezza prima di cancellazioni o trapianti. |

---

## 🧩 Struttura del Codice Sorgente (`src/`)

Tutti i file sorgente sono interamente documentati con commenti JSDoc e inline in italiano:

- [`src/types.ts`](src/types.ts): Interfacce TypeScript del modello di dominio (`ProjectInfo`, `ConversationSummary`, `TokenUsageSummary`, `ArtifactInfo`, `TranscriptStep`, `TranscriptToolCall`, `TranscriptMedia`).
- [`src/services/antigravityDataService.ts`](src/services/antigravityDataService.ts): Servizio core di accesso al filesystem, parsing di `.json`, `.pbtxt`, Protobuf binari (`.pb` / `.db`) e `.jsonl`, oltre a backup, cancellazione, spostamento e trapianto SQLite.
- [`src/providers/projectsTreeProvider.ts`](src/providers/projectsTreeProvider.ts): Implementazione di `ProjectsTreeProvider` (`vscode.TreeDataProvider`) per la vista gerarchica `Projects & Conversations` e di `AntigravityDecorationProvider` (`vscode.FileDecorationProvider`).
- [`src/providers/resourcesTreeProvider.ts`](src/providers/resourcesTreeProvider.ts): Implementazione di `ResourcesTreeProvider` (`vscode.TreeDataProvider`) per il secondo pannello ad albero inverso `Artifacts & Resources` (lista per data o raggruppata per progetto).
- [`src/providers/conversationsTreeProvider.ts`](src/providers/conversationsTreeProvider.ts): Provider secondario dedicato alle conversazioni standalone.
- [`src/webview/conversationWebviewPanel.ts`](src/webview/conversationWebviewPanel.ts): Gestione del pannello Webview interattivo per l'ispezione degli step della conversazione, con indicatori temporali in giallo e filtri dinamici.
- [`src/extension.ts`](src/extension.ts): Entry point dell'estensione (`activate` / `deactivate`) e registrazione di tutti i comandi e listener di configurazione.

---

## ⚙️ Impostazioni (`Settings`)

| Impostazione | Tipo | Default | Descrizione |
| :--- | :--- | :--- | :--- |
| `antigravityManager.appDataPath` | `string` | `""` | Percorso personalizzato per `~/.gemini/antigravity` (se vuoto, usa `<HOME>/.gemini/antigravity`). |
| `antigravityManager.additionalProjectPaths` | `string[]` | `[]` | Elenco di cartelle progetto aggiuntive da mostrare nella vista Projects. |
| `antigravityManager.useFullTranscript` | `boolean` | `true` | Risolve automaticamente i campi troncati leggendo da `transcript_full.jsonl`. |
| `antigravityManager.hideSubagentsInRoot` | `boolean` | `true` | Nasconde i subagenti dal livello principale mostrandoli annidati sotto la conversazione madre. |
| `antigravityManager.yellowConversationBadge` | `boolean` | `false` | Se attivo, applica una `FileDecoration` gialla (`charts.yellow`) con badge compatto (`2d`, `5d`, `1M`) sulle conversazioni nella TreeView. |
| `antigravityManager.backupBeforeModify` | `boolean` | `true` | Crea automaticamente un backup completo in `~/.gemini/antigravity/backups/` prima di eliminare, spostare o trapiantare una conversazione. |

---

## 🚀 Compilazione, Debug e Installazione Permanente

### 1. Esecuzione in modalità Debug (`F5`)
1. Clona il repository e apri la cartella del progetto (`vscode-antigravity-manager`) in VS Code.
2. Installa le dipendenze e compila il codice TypeScript:
   ```bash
   npm install
   npm run compile
   ```
3. Premi **`F5`** per avviare la finestra **Extension Development Host** con l'estensione attiva.

### 2. Installazione Permanente (senza Debug) tramite pacchetto `.vsix`
Per avere l'icona **Antigravity Manager** sempre presente nella barra a sinistra (Activity Bar) di VS Code o di Antigravity IDE:

1. Genera il pacchetto `.vsix` dalla cartella del progetto:
   ```bash
   npx @vscode/vsce package --allow-missing-repository
   ```
   *(oppure `npm run package` se `@vscode/vsce` è installato)*. Verrà creato il file `vscode-antigravity-manager-0.3.0.vsix`.
2. In VS Code / Antigravity IDE:
   - Apri la vista **Extensions** (`Ctrl+Shift+X`), clicca sul menu **`...`** in alto a destra e scegli **`Install from VSIX...`** (oppure apri la Command Palette con `Ctrl+Shift+P` e cerca **`Extensions: Install from VSIX...`**).
   - Seleziona il file `vscode-antigravity-manager-0.3.0.vsix`.

### 3. Alternativa Rapida: Link Simbolico / Copia nella cartella `extensions`
Se vuoi che ogni modifica compilata con `npm run compile` sia subito attiva senza rigenerare il `.vsix`, puoi copiare (o creare un junction link su Windows) la cartella del progetto dentro la directory delle estensioni utente:
- **Per VS Code**: `%USERPROFILE%\.vscode\extensions\vscode-antigravity-manager-0.3.0`
- **Per Antigravity IDE**: `%USERPROFILE%\.antigravity\extensions\vscode-antigravity-manager-0.3.0`

Esempio in PowerShell (crea un collegamento diretto `Junction` senza duplicare i file):
```powershell
New-Item -ItemType Junction -Path "$HOME\.antigravity\extensions\vscode-antigravity-manager-0.3.0" -Target "c:\path\to\vscode-antigravity-manager"
```
