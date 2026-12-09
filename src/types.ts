/**
 * Modulo delle definizioni di tipo (TypeScript Interfaces) per l'estensione
 * VS Code Antigravity Manager.
 *
 * Modella le strutture dati lette dal disco nei percorsi ufficiali di Google Antigravity:
 * - `~/.gemini/config/projects/*.json` (configurazione dei Projects)
 * - `~/.gemini/antigravity/agyhub_summaries_proto.pb` e `conversation_summaries.db` (sommari Protobuf)
 * - `~/.gemini/antigravity/annotations/<cid>.pbtxt` (titoli espliciti delle conversazioni)
 * - `~/.gemini/antigravity/brain/<cid>/` (artefatti, scratch files e log `transcript.jsonl`)
 * - `~/.gemini/antigravity/conversations/<cid>.db` (database SQLite della traiettoria)
 */

/**
 * Rappresenta una singola invocazione di uno strumento (Tool Call) effettuata dall'agente
 * all'interno di uno step di tipo `PLANNER_RESPONSE` nel file `transcript.jsonl`.
 */
export interface TranscriptToolCall {
  /** Nome dello strumento invocato (es. `read_file`, `edit_file`, `run_command`, `invoke_subagent`). */
  name: string;
  /** Mappa chiave-valore degli argomenti passati allo strumento (opzionale). */
  args?: Record<string, unknown>;
}

/**
 * Rappresenta un allegato multimediale (es. immagine caricata dall'utente) associato a uno step
 * della conversazione in `transcript.jsonl`.
 */
export interface TranscriptMedia {
  /** Tipo MIME del file multimediale (es. `image/png`, `image/jpeg`). */
  mime_type: string;
  /** Percorso o URI sul disco in cui è salvato il file multimediale. */
  uri: string;
}

/**
 * Rappresenta una riga (step/azione) del file JSON Lines `transcript.jsonl` o `transcript_full.jsonl`
 * situato in `~/.gemini/antigravity/brain/<cid>/.system_generated/logs/`.
 */
export interface TranscriptStep {
  /** Indice progressivo (0-based) dello step all'interno della traiettoria della conversazione. */
  step_index: number;
  /** Sorgente dell'azione: `USER_EXPLICIT` (utente), `MODEL` (modello AI), `SYSTEM` (sistema). */
  source: 'USER_EXPLICIT' | 'MODEL' | 'SYSTEM' | string;
  /** Tipologia dello step: `USER_INPUT`, `PLANNER_RESPONSE`, `GENERIC` (output tool), `SYSTEM_MESSAGE`. */
  type:
    | 'USER_INPUT'
    | 'PLANNER_RESPONSE'
    | 'GENERIC'
    | 'SYSTEM_MESSAGE'
    | string;
  /** Stato di completamento dello step (`DONE`, `ERROR`, ecc.). */
  status: 'DONE' | 'ERROR' | string;
  /** Timestamp ISO 8601 di creazione dello step. */
  created_at: string;
  /** Contenuto testuale dello step (es. prompt dell'utente racchiuso in `<USER_REQUEST>`, risposta del modello o output di un tool). */
  content?: string;
  /** Ragionamento interno (Chain-of-Thought / Thinking Process) generato dal modello negli step `PLANNER_RESPONSE`. */
  thinking?: string;
  /** Elenco delle chiamate agli strumenti (tool calls) effettuate dal modello in questo step. */
  tool_calls?: TranscriptToolCall[];
  /** Eventuali file multimediali allegati allo step. */
  media?: TranscriptMedia[];
  /**
   * Elenco dei campi troncati nella versione compatta `transcript.jsonl` (es. `["content"]`, `["thinking"]`).
   * Quando presente, l'estensione recupera automaticamente il contenuto integrale dalla riga corrispondente
   * in `transcript_full.jsonl`.
   */
  truncated_fields?: string[];
  /** Numero di token di input consumati nello step (se presente). */
  input_tokens?: number;
  /** Numero di token letti dalla cache nello step (se presente). */
  cache_read_tokens?: number;
  /** Numero di token di output generati nello step (se presente). */
  output_tokens?: number;
}

/**
 * Riepilogo dei token consumati da una conversazione (somma degli step `PLANNER_RESPONSE`).
 */
export interface TokenUsageSummary {
  /** Totale token di input freschi consumati. */
  inputTokens: number;
  /** Totale token letti dalla cache. */
  cacheReadTokens: number;
  /** Totale token di output generati. */
  outputTokens: number;
  /** Somma complessiva (`inputTokens + cacheReadTokens + outputTokens`). */
  totalTokens: number;
}

/**
 * Descrive un file generato dall'agente nella cartella `brain/<cid>/` (Artifact Markdown/immagine)
 * oppure nella sottocartella `brain/<cid>/scratch/` (Scratch File temporaneo).
 */
export interface ArtifactInfo {
  /** Nome base del file (es. `walkthrough.md`, `plan.md`). */
  name: string;
  /** Percorso assoluto del file sul disco. */
  filePath: string;
  /** Data e ora dell'ultima modifica del file (`mtime`). */
  updatedAt: Date;
  /** Indica se il file proviene dalla sottocartella `scratch/` (`true`) o dalla radice `brain/<cid>/` (`false`). */
  isScratch: boolean;
}

/**
 * Riepilogo completo di una conversazione di Antigravity, arricchito con i metadati
 * estratti da `.pbtxt`, `agyhub_summaries_proto.pb`, `conversations/<cid>.db` e `brain/<cid>/`.
 */
export interface ConversationSummary {
  /** UUID univoco della conversazione (36 caratteri esadecimali con trattini). */
  id: string;
  /** Titolo visualizzato nella UI (dal file `.pbtxt`, oppure estratto dal primo prompt utente). */
  title: string;
  /** `true` se la conversazione possiede un titolo esplicito salvato in `annotations/<cid>.pbtxt`. */
  hasExplicitTitle: boolean;
  /** ID del progetto a cui appartiene la conversazione (UUID del progetto o `'outside-of-project'`). */
  projectId?: string;
  /** Nome leggibile del progetto associato (es. `backend-service`, `legacy-core`, `web-portal`). */
  projectName?: string;
  /** URI del workspace rilevato nel record Protobuf (es. `file:///path/to/workspace`). */
  workspaceUri?: string;
  /** Indica se questa conversazione è in realtà l'esecuzione di un subagente invocato da un'altra conversazione. */
  isSubagent: boolean;
  /** UUID della conversazione padre, se questa conversazione è un subagente. */
  parentId?: string;
  /** Titolo leggibile della conversazione padre, se questa conversazione è un subagente risolto. */
  parentTitle?: string;
  /** Elenco dei subagenti figli invocati all'interno di questa conversazione. */
  subagents: ConversationSummary[];
  /** Percorso assoluto della cartella `brain/<cid>`. */
  folderPath: string;
  /** Percorso assoluto del database SQLite `conversations/<cid>.db`. */
  dbPath: string;
  /** Percorso assoluto del file Protobuf text `annotations/<cid>.pbtxt`. */
  annotationPath: string;
  /** Percorso assoluto del file `transcript.jsonl` compatto. */
  transcriptPath: string;
  /** Percorso assoluto del file `transcript_full.jsonl` integrale. */
  fullTranscriptPath: string;
  /** Contenuto grezzo del file `annotations/<cid>.pbtxt`, se presente. */
  rawAnnotationContent?: string;
  /** Data di creazione della conversazione. */
  createdAt: Date;
  /** Data di ultimo aggiornamento della conversazione. */
  updatedAt: Date;
  /** Numero totale di step registrati in `transcript.jsonl`. */
  stepCount: number;
  /** Riepilogo dei token consumati direttamente da questa conversazione (esclusi eventuali subagenti). */
  tokenUsage: TokenUsageSummary;
  /** Totale complessivo dei token consumati da questa conversazione inclusi tutti i subagenti figli. */
  totalTokensWithSubagents: number;
  /** Elenco degli artefatti salvati nella cartella `brain/<cid>/`. */
  artifacts: ArtifactInfo[];
  /** Elenco dei file temporanei salvati in `brain/<cid>/scratch/`. */
  scratchFiles: ArtifactInfo[];
}

/**
 * Rappresenta un Project di Antigravity configurato in `~/.gemini/config/projects/<uuid>.json`
 * oppure aggiunto manualmente dall'utente nelle impostazioni dell'estensione.
 */
export interface ProjectInfo {
  /** Identificativo univoco del progetto (UUID dal file JSON in `~/.gemini/config/projects/` o percorso cartella). */
  id: string;
  /** Nome del progetto (es. `backend-service`, `legacy-core`, `web-portal`). */
  name: string;
  /** Percorso assoluto del file di configurazione `~/.gemini/config/projects/<uuid>.json` (se `source === 'antigravity-config'`). */
  configFilePath?: string;
  /** Percorso locale sul filesystem della cartella principale del progetto (`folderPaths[0]`). */
  folderPath: string;
  /** Elenco di tutti i percorsi locali sul filesystem associati alle risorse del progetto (`folderUris`). */
  folderPaths: string[];
  /** Elenco degli URI (`file:///...`) associati alle risorse del progetto. */
  folderUris: string[];
  /** Origine del progetto: configurazione nativa Antigravity (`antigravity-config`), `scratch` o `custom`. */
  source: 'antigravity-config' | 'scratch' | 'custom';
  /** `true` se in almeno una delle cartelle del progetto sono presenti regole o skill di customizzazione. */
  hasAgentsCustomization: boolean;
  /** Elenco dei percorsi assoluti dei file di customizzazione trovati in tutte le cartelle del progetto. */
  customizationFiles: string[];
  /** Conversazioni appartenenti a questo progetto, ordinate dalla più recente. */
  conversations: ConversationSummary[];
  /** `true` se il progetto non ha alcuna conversazione né subagente associato (`0` conversazioni totali). */
  isEmpty: boolean;
  /** Data dell'ultimo aggiornamento del progetto o della sua conversazione più recente. */
  updatedAt: Date;
}

/**
 * Descrive un singolo file di customizzazione (di progetto o globale in `~/.gemini/`) arricchito
 * con data di modifica e riferimento opzionale al progetto proprietario, utilizzato nella vista inversa delle risorse.
 */
export interface CustomizationFileInfo {
  /** Nome base del file (es. `SKILL.md`, `AGENTS.md`, `coding-rules.md`). */
  name: string;
  /** Percorso relativo rispetto alla cartella sorgente che contiene il file (es. `.agents/rules/coding.md` o `AGENTS.md`). */
  relativePath: string;
  /** Percorso assoluto del file sul disco. */
  filePath: string;
  /** Percorso assoluto della cartella radice (del progetto o `~/.gemini`) da cui proviene il file. */
  sourceFolderPath: string;
  /** Data di ultima modifica del file (`mtime`). */
  updatedAt: Date;
  /** `true` se il file appartiene alle regole/skill globali utente (`~/.gemini/`), `false` se appartiene a un progetto. */
  isGlobal: boolean;
  /** Progetto a cui appartiene questo file di customizzazione (`undefined` quando `isGlobal === true`). */
  project?: ProjectInfo;
}

/**
 * Descrive uno snapshot di backup salvato in `~/.gemini/antigravity/backups/<folder>/`
 * prima di operazioni di eliminazione, spostamento o trapianto.
 */
export interface BackupInfo {
  /** Nome della cartella di backup (es. `20261203_142000_delete_16780d68`). */
  folderName: string;
  /** Percorso assoluto della cartella di backup sul disco. */
  folderPath: string;
  /** UUID della conversazione salvata nel backup (se presente). */
  conversationId?: string;
  /** Titolo della conversazione salvata nel backup. */
  title: string;
  /** Operazione che ha generato il backup (`delete`, `move`, `transplant_...`). */
  operation: string;
  /** Data e ora di creazione del backup. */
  createdAt: Date;
  /** ID del progetto associato alla conversazione (se noto o risolto). */
  projectId?: string;
  /** Nome leggibile del progetto associato (se noto o risolto). */
  projectName?: string;
  /** Tipologie di elementi inclusi nello snapshot (`db`, `annotation`, `brain`). */
  backedUpItems: string[];
  /** File ispezionabili presenti dentro la cartella di backup (`manifest.json`, `.pbtxt`, file in `brain/`). */
  inspectableFiles: Array<{
    label: string;
    filePath: string;
    updatedAt: Date;
  }>;
}
