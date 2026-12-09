/**
 * Servizio centrale di accesso ai dati di Google Antigravity (`AntigravityDataService`).
 *
 * Questo modulo si occupa di leggere, decodificare, modificare, spostare ed eliminare
 * i file di storage utilizzati da Antigravity sul filesystem locale dell'utente:
 *
 * 1. **Projects (`~/.gemini/config/projects/*.json`)**:
 *    Ogni file JSON definisce un progetto (es. `backend-service`, `legacy-core`, `web-portal`)
 *    con il proprio `id` (UUID), `name` e gli URI delle cartelle (`projectResources.resources`).
 *    Il file speciale `outside-of-project.json` rappresenta le conversazioni non associate a un progetto.
 *
 * 2. **Sommari Protobuf (`~/.gemini/antigravity/agyhub_summaries_proto.pb` e `conversation_summaries.db`)**:
 *    Contengono i record binari Protobuf che legano l'UUID di ciascuna conversazione al `project_id`
 *    del progetto di appartenenza (oppure alla stringa `"outside-of-project"`).
 *
 * 3. **Annotazioni (`~/.gemini/antigravity/annotations/<conversation-uuid>.pbtxt`)**:
 *    File in formato Protobuf Text contenenti il titolo esplicito assegnato alla conversazione
 *    (`title:"..."`) e il timestamp di ultima visualizzazione (`last_user_view_time`).
 *
 * 4. **Traiettorie, Log e Artefatti (`~/.gemini/antigravity/brain/<conversation-uuid>/`)**:
 *    Contiene i file Markdown degli artefatti, la sottocartella `scratch/` e i log JSONL
 *    `.system_generated/logs/transcript.jsonl` (compatto) e `transcript_full.jsonl` (integrale).
 *
 * 5. **Backup di sicurezza (`~/.gemini/antigravity/backups/`)**:
 *    Directory dedicata in cui l'estensione salva uno snapshot completo (`.db`, `.pbtxt`, `brain/` e `manifest.json`)
 *    prima di eseguire operazioni distruttive o di trapianto/spostamento tra progetti, evitando di
 *    sporcare `conversations/` e `brain/` con file `.backup_*`.
 */

import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as vscode from 'vscode';
import {
  ArtifactInfo,
  BackupInfo,
  ConversationSummary,
  CustomizationFileInfo,
  ProjectInfo,
  TokenUsageSummary,
  TranscriptStep,
} from '../types';

const execFileAsync = promisify(execFile);

/** Espressione regolare per validare un UUID standard a 36 caratteri (es. `16780d68-517b-4e21-aa75-8756abdb086a`). */
const UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Elenco delle tabelle SQLite da copiare durante un'operazione di trapianto conversazione,
 * allineato esattamente a `TABLES_TO_COPY` dello script `transplant_chat.py`.
 */
const TABLES_TO_COPY = [
  'steps',
  'gen_metadata',
  'executor_metadata',
  'parent_references',
  'battle_mode_infos',
];

/**
 * Struttura interna di un file JSON di configurazione progetto in `~/.gemini/config/projects/<uuid>.json`.
 */
interface RawProjectConfigFile {
  /** UUID del progetto (o `"outside-of-project"`). */
  id?: string;
  /** Nome visibile del progetto (es. `"backend-service"`, `"legacy-core"`). */
  name?: string;
  /** Risorse (cartelle locali o repository Git) associate al progetto. */
  projectResources?: {
    resources?: Array<{
      folderUri?: string;
      gitFolder?: {
        folderUri?: string;
      };
    }>;
  };
}

/**
 * Metadati estratti da un singolo record all'interno di `agyhub_summaries_proto.pb`
 * o `conversation_summaries.db`.
 */
export interface ProtoSummaryEntry {
  /** UUID della conversazione. */
  conversationId: string;
  /** UUID del progetto associato oppure `'outside-of-project'`. */
  projectId?: string;
  /** Eventuale titolo estratto dal sommario. */
  title?: string;
  /** URI del workspace (`file:///...`) associato alla conversazione. */
  workspaceUri?: string;
  /**
   * Indica se l'UUID è stato trovato come campo interno di un subagente (`*$<uuid>`)
   * anziché come conversazione principale (`\n$<uuid>`) all'inizio del record Protobuf.
   */
  isSubagentInProto?: boolean;
}

/**
 * Servizio principale per la lettura e la gestione di Projects, Conversations,
 * Annotations (`.pbtxt`), Transcripts (`.jsonl`), Artifacts, Backups e Transplant di Antigravity.
 */
export class AntigravityDataService {
  /** Durata in millisecondi della cache in memoria per evitare scansioni concorrenti duplicate tra i pannelli. */
  private static readonly CACHE_TTL_MS = 5000;

  private cachedAllConversationsPromise: Promise<
    Map<string, ConversationSummary>
  > | null = null;
  private cachedAllConversationsAt = 0;

  private cachedProjectsPromise: Promise<ProjectInfo[]> | null = null;
  private cachedProjectsAt = 0;

  /**
   * Invalida la cache interna forzando la rilettura da disco alla successiva richiesta delle TreeView.
   */
  public invalidateCache(): void {
    this.cachedAllConversationsPromise = null;
    this.cachedAllConversationsAt = 0;
    this.cachedProjectsPromise = null;
    this.cachedProjectsAt = 0;
  }
  /**
   * Restituisce il percorso della directory AppData di Antigravity:
   * legge prima l'eventuale impostazione utente `antigravityManager.appDataPath`;
   * se vuota, utilizza il percorso predefinito `~/.gemini/antigravity`.
   */
  public getAppDataPath(): string {
    const config = vscode.workspace.getConfiguration('antigravityManager');
    const customPath = config.get<string>('appDataPath', '').trim();
    if (customPath) {
      return customPath;
    }
    return path.join(os.homedir(), '.gemini', 'antigravity');
  }

  /**
   * Restituisce la directory radice `~/.gemini` dell'utente, utilizzata da Antigravity
   * per configurazioni globali (`AGENTS.md`, `GEMINI.md`, `config/`).
   */
  public getGeminiHomeDir(): string {
    return path.join(os.homedir(), '.gemini');
  }

  /**
   * Restituisce il percorso `~/.gemini/config/projects` dove Antigravity memorizza
   * i file `<project-uuid>.json` per ciascun progetto registrato.
   */
  public getProjectsConfigDir(): string {
    return path.join(this.getGeminiHomeDir(), 'config', 'projects');
  }

  /**
   * Restituisce il percorso `~/.gemini/antigravity/projects` dove Antigravity può creare
   * le sottocartelle di workspace interne dedicate ai singoli progetti.
   */
  public getInternalProjectsDir(): string {
    return path.join(this.getAppDataPath(), 'projects');
  }

  /**
   * Restituisce il percorso `~/.gemini/antigravity/brain` contenente le sottocartelle
   * delle conversazioni con artefatti, scratch files e `.system_generated/logs/transcript.jsonl`.
   */
  public getBrainPath(): string {
    return path.join(this.getAppDataPath(), 'brain');
  }

  /**
   * Restituisce il percorso `~/.gemini/antigravity/conversations` contenente i file SQLite `<cid>.db`.
   */
  public getConversationsDbDir(): string {
    return path.join(this.getAppDataPath(), 'conversations');
  }

  /**
   * Restituisce il percorso `~/.gemini/antigravity/annotations` contenente i file `<cid>.pbtxt`.
   */
  public getAnnotationsDir(): string {
    return path.join(this.getAppDataPath(), 'annotations');
  }

  /**
   * Restituisce il percorso `~/.gemini/antigravity/backups` dove l'estensione salva
   * i backup di sicurezza prima di cancellazioni o spostamenti/trapianti, mantenendo
   * pulite le directory `conversations/` e `brain/`.
   */
  public getBackupsDir(): string {
    return path.join(this.getAppDataPath(), 'backups');
  }

  /**
   * Restituisce il percorso del file JSON locale in cui l'estensione memorizza
   * eventuali riassegnazioni manuali `conversationId -> projectId`.
   */
  public getProjectOverridesPath(): string {
    return path.join(
      this.getAppDataPath(),
      'antigravity_manager_overrides.json'
    );
  }

  /**
   * Restituisce il percorso `~/.gemini/antigravity/scratch` per i progetti scratch predefiniti.
   */
  public getDefaultScratchProjectsPath(): string {
    return path.join(this.getAppDataPath(), 'scratch');
  }

  /**
   * Legge la mappa delle riassegnazioni manuali `conversationId -> projectId`
   * salvata in `~/.gemini/antigravity/antigravity_manager_overrides.json`.
   */
  public async readProjectOverrides(): Promise<Record<string, string>> {
    const filePath = this.getProjectOverridesPath();
    if (!fs.existsSync(filePath)) {
      return {};
    }
    try {
      const raw = await fs.promises.readFile(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      return typeof parsed === 'object' && parsed !== null ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * Salva o aggiorna la riassegnazione `conversationId -> projectId` nel file di override.
   */
  private async saveProjectOverride(
    cid: string,
    targetProjectId: string
  ): Promise<void> {
    const overrides = await this.readProjectOverrides();
    overrides[cid.toLowerCase()] = targetProjectId;
    await fs.promises.writeFile(
      this.getProjectOverridesPath(),
      JSON.stringify(overrides, null, 2),
      'utf-8'
    );
  }

  /**
   * Rimuove l'eventuale riassegnazione manuale per `cid` (es. quando una conversazione viene eliminata).
   */
  private async removeProjectOverride(cid: string): Promise<void> {
    const overrides = await this.readProjectOverrides();
    const key = cid.toLowerCase();
    if (key in overrides) {
      delete overrides[key];
      await fs.promises.writeFile(
        this.getProjectOverridesPath(),
        JSON.stringify(overrides, null, 2),
        'utf-8'
      );
    }
  }

  /**
   * Formatta una data in stile relativo compatto (`"now"`, `"7m"`, `"4h"`, `"2d"`, `"1mo"`),
   * replicando il formato utilizzato nella sidebar nativa di Antigravity 2.0.
   *
   * @param date Data dell'ultimo aggiornamento.
   * @returns Stringa del tempo relativo trascorso.
   */
  public formatRelativeAge(date: Date): string {
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 0) {
      return 'now';
    }
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1) {
      return 'now';
    }
    if (minutes < 60) {
      return `${minutes}m`;
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
      return `${hours}h`;
    }
    const days = Math.floor(hours / 24);
    if (days < 30) {
      return `${days}d`;
    }
    const months = Math.floor(days / 30);
    return `${months}mo`;
  }

  /**
   * Restituisce una versione ultra-compatta (massimo 2 caratteri) dell'età relativa,
   * richiesta dall'API `vscode.FileDecoration.badge` di VS Code che accetta al massimo 2 caratteri.
   *
   * @param date Data dell'ultimo aggiornamento.
   * @returns Stringa di 1 o 2 caratteri (es. `"nw"`, `"5m"`, `"4h"`, `"2d"`, `"9+"`, `"1M"`).
   */
  public formatCompactBadgeAge(date: Date): string {
    const diffMs = Date.now() - date.getTime();
    if (diffMs < 60000) {
      return 'nw';
    }
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 10) {
      return `${minutes}m`;
    }
    if (minutes < 60) {
      return `${Math.floor(minutes / 10)}0m`.slice(0, 2);
    }
    const hours = Math.floor(minutes / 60);
    if (hours < 10) {
      return `${hours}h`;
    }
    if (hours < 24) {
      return '1d';
    }
    const days = Math.floor(hours / 24);
    if (days < 10) {
      return `${days}d`;
    }
    if (days < 30) {
      return `${Math.floor(days / 7)}w`;
    }
    const months = Math.floor(days / 30);
    if (months < 10) {
      return `${months}M`;
    }
    return '9M';
  }

  /**
   * Converte un URI di cartella (es. `"file:///c%3A/path/to/project"` o `"file:///path/to/project"`)
   * in un percorso locale normalizzato del sistema operativo.
   *
   * @param uriStr Stringa URI proveniente da un file `.json` o dal Protobuf.
   */
  public uriToFsPath(uriStr: string): string {
    try {
      return vscode.Uri.parse(uriStr).fsPath;
    } catch {
      const decoded = decodeURIComponent(uriStr).replace(/^file:\/\/\/?/i, '');
      return path.normalize(decoded);
    }
  }

  /**
   * Scansiona la directory `~/.gemini/config/projects/*.json` e costruisce una mappa
   * `projectId -> { id, name, folderUris, folderPaths, folderPath }` per tutti i progetti configurati in Antigravity
   * (escludendo `outside-of-project.json` che rappresenta l'assenza di progetto).
   */
  public async readConfiguredProjectsMap(): Promise<
    Map<
      string,
      {
        id: string;
        name: string;
        configFilePath: string;
        folderUris: string[];
        folderPaths: string[];
        folderPath: string;
      }
    >
  > {
    const projectsDir = this.getProjectsConfigDir();
    const map = new Map<
      string,
      {
        id: string;
        name: string;
        configFilePath: string;
        folderUris: string[];
        folderPaths: string[];
        folderPath: string;
      }
    >();

    if (!fs.existsSync(projectsDir)) {
      return map;
    }

    try {
      const entries = await fs.promises.readdir(projectsDir, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        // Considera solo i file con estensione .json
        if (!entry.isFile() || !entry.name.endsWith('.json')) {
          continue;
        }
        // Ignora il segnaposto per le conversazioni fuori progetto
        if (entry.name === 'outside-of-project.json') {
          continue;
        }

        const fullPath = path.join(projectsDir, entry.name);
        try {
          const raw = await fs.promises.readFile(fullPath, 'utf-8');
          const parsed = JSON.parse(raw) as RawProjectConfigFile;
          const id = parsed.id || path.basename(entry.name, '.json');
          const name = parsed.name || id;
          const folderUris: string[] = [];
          const folderPaths: string[] = [];
          const seenPaths = new Set<string>();

          // Estrae tutti i folderUri dalle risorse del progetto (sia cartelle semplici che gitFolder)
          const resources = parsed.projectResources?.resources || [];
          for (const r of resources) {
            const candidateUris = [r.gitFolder?.folderUri, r.folderUri];
            for (const u of candidateUris) {
              if (!u) {
                continue;
              }
              if (!folderUris.includes(u)) {
                folderUris.push(u);
              }
              const fsPath = this.uriToFsPath(u);
              if (fsPath) {
                const normKey = this.normalizeFsKey(fsPath);
                if (!seenPaths.has(normKey)) {
                  seenPaths.add(normKey);
                  folderPaths.push(fsPath);
                }
              }
            }
          }

          const folderPath = folderPaths.length > 0 ? folderPaths[0] : '';

          map.set(id, {
            id,
            name,
            configFilePath: fullPath,
            folderUris,
            folderPaths,
            folderPath,
          });
        } catch {
          // Ignora file JSON malformati o non leggibili
        }
      }
    } catch {
      // Ignora errori di accesso alla directory
    }

    return map;
  }

  /**
   * Analizza i file binari `~/.gemini/antigravity/agyhub_summaries_proto.pb` e
   * `~/.gemini/antigravity/conversation_summaries.db` per associare ciascuna conversazione
   * al proprio `projectId` (`<project-uuid>` o `'outside-of-project'`).
   *
   * @param knownProjectIds Insieme degli UUID dei progetti letti da `~/.gemini/config/projects/*.json`.
   */
  public async parseAgyhubSummariesProto(
    knownProjectIds: Set<string>
  ): Promise<Map<string, ProtoSummaryEntry>> {
    const result = new Map<string, ProtoSummaryEntry>();
    const filesToScan = [
      path.join(this.getAppDataPath(), 'agyhub_summaries_proto.pb'),
      path.join(this.getAppDataPath(), 'conversation_summaries.db'),
    ];

    for (const filePath of filesToScan) {
      if (!fs.existsSync(filePath)) {
        continue;
      }
      try {
        const buf = await fs.promises.readFile(filePath);
        this.extractProtoEntriesFromBuffer(buf, knownProjectIds, result);
      } catch {
        // Ignora errori di lettura sul singolo file
      }
    }

    return result;
  }

  /**
   * Effettua il parsing dei record Protobuf contenuti nel buffer binario.
   *
   * Struttura verificata in `agyhub_summaries_proto.pb`:
   * - Ogni record di riepilogo conversazione termina con il campo `project_id`, che vale:
   *   - l'UUID di 36 caratteri di uno dei progetti in `~/.gemini/config/projects/*.json`, oppure
   *   - la stringa letterale `outside-of-project`.
   * - All'inizio del record, il primo UUID preceduto dai byte `0x0a 0x24` (`\n$<uuid>`)
   *   è sempre l'ID della **conversazione principale** (`mainCid`).
   * - Quando una conversazione ha invocato dei subagenti (es. `research`), all'interno dello
   *   stesso record compaiono anche i riferimenti all'ultimo step del subagente, preceduti da
   *   `0x2a 0x24` (`*$<sub_uuid>2$<sub_uuid>`). Distinguere `\n$` da `*$` evita che il
   *   subagente sovrascriva la conversazione padre nel progetto.
   */
  private extractProtoEntriesFromBuffer(
    buf: Buffer,
    knownProjectIds: Set<string>,
    outMap: Map<string, ProtoSummaryEntry>
  ): void {
    const raw = buf.toString('latin1');

    // Costruisce la regex dei terminatori di record: "outside-of-project" oppure uno dei Project UUID noti
    const escapedPids = Array.from(knownProjectIds).map((id: string) =>
      id.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')
    );
    const terminatorTokens = ['outside-of-project', ...escapedPids];
    const terminatorRegex = new RegExp(
      `(${terminatorTokens.join('|')})`,
      'gi'
    );

    // Regex per individuare gli UUID di 36 byte preceduti dal byte di lunghezza Protobuf 0x24 ('$')
    const uuidRegex =
      /\$([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;

    let recordStart = 0;
    let termMatch: RegExpExecArray | null;

    while ((termMatch = terminatorRegex.exec(raw)) !== null) {
      const matchedProjectToken = termMatch[1];
      const recordEnd = termMatch.index;

      // Delimita il chunk del record corrente (massimo 4000 byte prima del terminatore per gestire anche SQLite)
      const chunkStart = Math.max(recordStart, recordEnd - 4000);
      const chunk = raw.slice(chunkStart, recordEnd);
      recordStart = termMatch.index + matchedProjectToken.length;

      // Risolve l'ID canonico del progetto preservando il case originale
      let projectId = 'outside-of-project';
      if (matchedProjectToken.toLowerCase() !== 'outside-of-project') {
        for (const pid of knownProjectIds) {
          if (pid.toLowerCase() === matchedProjectToken.toLowerCase()) {
            projectId = pid;
            break;
          }
        }
      }

      // Raccoglie tutti gli UUID di conversazione presenti nel chunk (escludendo gli UUID che sono ID di progetto)
      const uuidsInChunk: Array<{ uuid: string; index: number }> = [];
      let um: RegExpExecArray | null;
      uuidRegex.lastIndex = 0;
      while ((um = uuidRegex.exec(chunk)) !== null) {
        const u = um[1].toLowerCase();
        let isProj = false;
        for (const pid of knownProjectIds) {
          if (pid.toLowerCase() === u) {
            isProj = true;
            break;
          }
        }
        if (!isProj) {
          uuidsInChunk.push({ uuid: u, index: um.index });
        }
      }

      if (uuidsInChunk.length === 0) {
        continue;
      }

      // Estrae l'eventuale URI del workspace presente nel chunk
      const uriMatch = chunk.match(/file:\/\/\/[A-Za-z0-9%._\-/:]+/);
      const workspaceUri = uriMatch ? uriMatch[0] : undefined;

      // Individua la conversazione principale: il primo UUID preceduto dal tag Protobuf 0x0a ('\n')
      let mainCid = uuidsInChunk[0].uuid;
      for (const item of uuidsInChunk) {
        if (item.index > 0 && chunk.charCodeAt(item.index - 1) === 0x0a) {
          mainCid = item.uuid;
          break;
        }
      }

      const existingMain = outMap.get(mainCid);
      if (!existingMain || !existingMain.projectId) {
        outMap.set(mainCid, {
          conversationId: mainCid,
          projectId,
          workspaceUri: workspaceUri ?? existingMain?.workspaceUri,
          isSubagentInProto: false,
        });
      }

      // Eventuali altri UUID nel medesimo record preceduti da 0x2a ('*') sono subagenti invocati dalla conversazione
      for (const item of uuidsInChunk) {
        if (
          item.uuid !== mainCid &&
          item.index > 0 &&
          chunk.charCodeAt(item.index - 1) === 0x2a
        ) {
          const existingSub = outMap.get(item.uuid);
          if (!existingSub) {
            outMap.set(item.uuid, {
              conversationId: item.uuid,
              projectId,
              workspaceUri,
              isSubagentInProto: true,
            });
          }
        }
      }
    }
  }

  /**
   * Legge il file Protobuf Text `~/.gemini/antigravity/annotations/<cid>.pbtxt`
   * ed estrae il campo `title:"..."` se presente.
   *
   * @param annotationPath Percorso assoluto del file `.pbtxt`.
   */
  public async readAnnotationInfo(
    annotationPath: string
  ): Promise<{ title: string | null; rawContent: string }> {
    if (!fs.existsSync(annotationPath)) {
      return { title: null, rawContent: '' };
    }
    try {
      const rawContent = await fs.promises.readFile(annotationPath, 'utf-8');
      const match = rawContent.match(/title:\s*"([^"]*)"/);
      return {
        title: match && match[1] ? match[1].trim() : null,
        rawContent,
      };
    } catch {
      return { title: null, rawContent: '' };
    }
  }

  /**
   * Aggiorna o imposta il titolo di una conversazione scrivendo nel file
   * `~/.gemini/antigravity/annotations/<cid>.pbtxt` senza alterare gli altri campi
   * (come `last_user_view_time`).
   *
   * @param cid UUID della conversazione.
   * @param newTitle Nuovo titolo da salvare.
   */
  public async updateConversationTitle(
    cid: string,
    newTitle: string
  ): Promise<boolean> {
    const annotDir = this.getAnnotationsDir();
    const annotPath = path.join(annotDir, `${cid}.pbtxt`);
    const escapedTitle = newTitle.replace(/"/g, '\\"');

    try {
      await fs.promises.mkdir(annotDir, { recursive: true });
      if (fs.existsSync(annotPath)) {
        const content = await fs.promises.readFile(annotPath, 'utf-8');
        let updated = content.replace(
          /title:\s*"[^"]*"/,
          `title:"${escapedTitle}"`
        );
        if (updated === content) {
          updated = `title:"${escapedTitle}"  ` + content;
        }
        await fs.promises.writeFile(annotPath, updated, 'utf-8');
      } else {
        await fs.promises.writeFile(
          annotPath,
          `title:"${escapedTitle}"\n`,
          'utf-8'
        );
      }
      this.invalidateCache();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Formatta la data corrente come stringa compatta `YYYYMMDD_HHMMSS` per i nomi delle cartelle di backup.
   */
  private formatBackupTimestamp(date = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
      `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
      `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
    );
  }

  /**
   * Crea un backup completo di una conversazione (`.db`, `.pbtxt`, `brain/` e `manifest.json`)
   * nella directory dedicata `~/.gemini/antigravity/backups/<timestamp>_<op>_<cid_short>/`.
   *
   * A differenza di `transplant_chat.py` (che creava `.db.backup_*` dentro `conversations/` e
   * `*_backup_*` dentro `brain/`), salvare i backup in `~/.gemini/antigravity/backups/` mantiene
   * perfettamente pulite le directory di lavoro di Antigravity.
   *
   * @param cid UUID della conversazione di cui eseguire il backup.
   * @param operationLabel Etichetta dell'operazione (es. `'delete'`, `'move'`, `'transplant_src'`, `'transplant_dst'`).
   * @returns Percorso assoluto della cartella di backup creata.
   */
  public async backupConversation(
    cid: string,
    operationLabel: string
  ): Promise<string> {
    const ts = this.formatBackupTimestamp();
    const shortId = cid.slice(0, 8);
    const backupFolder = path.join(
      this.getBackupsDir(),
      `${ts}_${operationLabel}_${shortId}`
    );

    await fs.promises.mkdir(backupFolder, { recursive: true });

    const dbPath = path.join(this.getConversationsDbDir(), `${cid}.db`);
    const annotPath = path.join(this.getAnnotationsDir(), `${cid}.pbtxt`);
    const brainFolder = path.join(this.getBrainPath(), cid);

    const backedUpItems: string[] = [];

    // 1. Copia il database SQLite `<cid>.db`
    if (fs.existsSync(dbPath)) {
      await fs.promises.copyFile(dbPath, path.join(backupFolder, `${cid}.db`));
      backedUpItems.push('db');
    }

    // 2. Copia il file di annotazione `<cid>.pbtxt`
    if (fs.existsSync(annotPath)) {
      await fs.promises.copyFile(
        annotPath,
        path.join(backupFolder, `${cid}.pbtxt`)
      );
      backedUpItems.push('annotation');
    }

    // 3. Copia ricorsivamente l'intera cartella `brain/<cid>`
    if (fs.existsSync(brainFolder)) {
      const dstBrain = path.join(backupFolder, 'brain');
      await fs.promises.cp(brainFolder, dstBrain, { recursive: true });
      backedUpItems.push('brain');
    }

    // 4. Risolve l'eventuale progetto associato per salvarlo permanentemente nel manifest del backup
    let projectId: string | undefined;
    let projectName: string | undefined;
    try {
      const projectsMap = await this.readConfiguredProjectsMap();
      const overrides = await this.readProjectOverrides();
      const protoMap = await this.parseAgyhubSummariesProto(
        new Set<string>(projectsMap.keys())
      );
      const cidLower = cid.toLowerCase();
      projectId = overrides[cidLower] || protoMap.get(cidLower)?.projectId;
      if (projectId && projectId !== 'outside-of-project') {
        projectName = projectsMap.get(projectId)?.name;
      }
    } catch {
      // Ignora eventuali errori di risoluzione metadati progetto durante il backup
    }

    // 5. Salva un manifest descrittivo del backup
    const { title } = await this.readAnnotationInfo(annotPath);
    const manifest = {
      schema_version: 1,
      created_at: new Date().toISOString(),
      operation: operationLabel,
      conversation_id: cid,
      title: title || '(Untitled Conversation)',
      project_id: projectId || 'outside-of-project',
      project_name: projectName,
      backed_up_items: backedUpItems,
    };
    await fs.promises.writeFile(
      path.join(backupFolder, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf-8'
    );

    this.invalidateCache();
    return backupFolder;
  }

  /**
   * Elimina permanentemente dal disco una conversazione (database `.db`, annotazione `.pbtxt`
   * e cartella `brain/<cid>`) ed eventualmente anche i suoi subagenti figli, creando prima
   * un backup opzionale in `~/.gemini/antigravity/backups/`.
   *
   * @param cid UUID della conversazione da eliminare.
   * @param createBackup Se `true`, esegue `backupConversation` prima della rimozione.
   * @param subagentIds Elenco opzionale degli UUID dei subagenti figli da eliminare insieme alla conversazione.
   */
  public async deleteConversation(
    cid: string,
    createBackup: boolean,
    subagentIds: string[] = []
  ): Promise<{ removedItems: string[]; backupPath?: string }> {
    let backupPath: string | undefined;
    if (createBackup) {
      backupPath = await this.backupConversation(cid, 'delete');
    }

    const removedItems: string[] = [];
    const allIdsToDelete = [cid, ...subagentIds];

    for (const targetId of allIdsToDelete) {
      const dbPath = path.join(this.getConversationsDbDir(), `${targetId}.db`);
      const annotPath = path.join(this.getAnnotationsDir(), `${targetId}.pbtxt`);
      const brainFolder = path.join(this.getBrainPath(), targetId);

      if (fs.existsSync(dbPath)) {
        await fs.promises.unlink(dbPath);
        if (targetId === cid) {
          removedItems.push('Database (.db)');
        }
      }

      if (fs.existsSync(annotPath)) {
        await fs.promises.unlink(annotPath);
        if (targetId === cid) {
          removedItems.push('Annotation (.pbtxt)');
        }
      }

      if (fs.existsSync(brainFolder)) {
        await fs.promises.rm(brainFolder, { recursive: true, force: true });
        if (targetId === cid) {
          removedItems.push('Brain folder');
        }
      }

      await this.removeProjectOverride(targetId);
    }

    if (subagentIds.length > 0) {
      removedItems.push(`${subagentIds.length} Subagents`);
    }

    this.invalidateCache();
    return { removedItems, backupPath };
  }

  /**
   * Sposta/riassegna una conversazione a un progetto specifico (`targetProjectId` oppure `'outside-of-project'`).
   *
   * Operazioni eseguite su tutti gli store di Antigravity:
   * 1. Se `createBackup` è `true`, crea un backup in `~/.gemini/antigravity/backups/`.
   * 2. Registra l'associazione in `~/.gemini/antigravity/antigravity_manager_overrides.json`.
   * 3. Aggiorna tramite Python (`sqlite3` + parser Protobuf wire-format con ricalcolo lunghezze varint):
   *    - `~/.gemini/antigravity/conversation_summaries.db` (tabella `conversation_summaries`: `project_id`,
   *      `workspace_uris`, `raw_summary` blob; e tabella `conversations_fts`: `project`, `workspace`).
   *    - `~/.gemini/antigravity/agyhub_summaries_proto.pb` (sostituendo nel record della conversazione sia il
   *      blocco `WorkspaceInfo` sia l'URI `file:///...` sia il `project_id`, ricalcolando i varint Protobuf).
   *    - `~/.gemini/antigravity/conversations/<cid>.db` (tabella `trajectory_metadata_blob`).
   */
  public async assignConversationToProject(
    cid: string,
    targetProjectId: string,
    createBackup: boolean
  ): Promise<{
    backupPath?: string;
    updatedProtoInPlace: boolean;
    updatedStores: string[];
  }> {
    let backupPath: string | undefined;
    if (createBackup) {
      backupPath = await this.backupConversation(cid, 'move');
    }

    // 1. Salva l'override persistente per l'estensione
    await this.saveProjectOverride(cid, targetProjectId);

    const projectsMap = await this.readConfiguredProjectsMap();
    const knownPids = Array.from(projectsMap.keys());
    const targetCfg =
      targetProjectId !== 'outside-of-project'
        ? projectsMap.get(targetProjectId)
        : undefined;

    // Costruisce gli URI plain (es. file:///c:/Users/...) e encoded (es. file:///c%3A/Users/...) del progetto target
    const targetEncodedUris = targetCfg?.folderUris || [];
    const targetEncodedUri =
      targetEncodedUris.length > 0 ? targetEncodedUris[0] : '';
    const targetPlainUri = targetEncodedUri
      ? decodeURIComponent(targetEncodedUri)
      : '';

    const appData = this.getAppDataPath();
    const sumDbPath = path.join(appData, 'conversation_summaries.db');
    const pbPath = path.join(appData, 'agyhub_summaries_proto.pb');
    const convDbPath = path.join(this.getConversationsDbDir(), `${cid}.db`);

    // Backup preventivo di agyhub_summaries_proto.pb nel folder di backup se presente
    if (backupPath && fs.existsSync(pbPath)) {
      try {
        await fs.promises.copyFile(
          pbPath,
          path.join(backupPath, 'agyhub_summaries_proto.pb.bak')
        );
      } catch {
        // Ignora
      }
    }

    // Script Python che aggiorna conversation_summaries.db, agyhub_summaries_proto.pb e conversations/<cid>.db
    // ricalcolando in modo esatto tutte le lunghezze varint del formato binario Protobuf.
    const pyMoveScript = `
import sqlite3, sys, os, json

cid = sys.argv[1].lower()
target_pid = sys.argv[2]
target_encoded_uri = sys.argv[3]
target_plain_uri = sys.argv[4]
known_pids = json.loads(sys.argv[5])
sum_db_path = sys.argv[6]
pb_path = sys.argv[7]
conv_db_path = sys.argv[8]

updated_stores = []

def read_varint(buf, pos):
    res = 0
    shift = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        res |= (b & 0x7f) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7
    raise ValueError("Truncated varint")

def encode_varint(val):
    out = bytearray()
    while val > 0x7f:
        out.append((val & 0x7f) | 0x80)
        val >>= 7
    out.append(val & 0x7f)
    return bytes(out)

def parse_proto_fields(buf):
    pos = 0
    fields = []
    n = len(buf)
    while pos < n:
        tag, pos = read_varint(buf, pos)
        if tag == 0:
            raise ValueError("Invalid tag 0")
        wt = tag & 7
        fn = tag >> 3
        if wt == 0:
            val, pos = read_varint(buf, pos)
            fields.append((fn, wt, val))
        elif wt == 1:
            if pos + 8 > n:
                raise ValueError("Truncated wt 1")
            fields.append((fn, wt, buf[pos:pos+8]))
            pos += 8
        elif wt == 2:
            ln, pos = read_varint(buf, pos)
            if pos + ln > n:
                raise ValueError("Truncated wt 2")
            fields.append((fn, wt, buf[pos:pos+ln]))
            pos += ln
        elif wt == 5:
            if pos + 4 > n:
                raise ValueError("Truncated wt 5")
            fields.append((fn, wt, buf[pos:pos+4]))
            pos += 4
        else:
            raise ValueError(f"Unsupported wire type {wt}")
    return fields

def serialize_proto_fields(fields):
    out = bytearray()
    for fn, wt, val in fields:
        out.extend(encode_varint((fn << 3) | wt))
        if wt == 0:
            out.extend(encode_varint(val))
        elif wt in (1, 5):
            out.extend(val)
        elif wt == 2:
            out.extend(encode_varint(len(val)))
            out.extend(val)
    return bytes(out)

def is_workspace_submsg(b):
    try:
        f = parse_proto_fields(b)
        if len(f) >= 2 and f[0][0] == 1 and f[0][1] == 2 and f[1][0] == 2 and f[1][1] == 2:
            if f[0][2].startswith(b"file:///") and f[1][2].startswith(b"file:///"):
                return True
    except Exception:
        pass
    return False

def find_template_workspace_submsg(conn, pid, plain_uri):
    if pid == "outside-of-project" or not plain_uri:
        return b""
    try:
        row = conn.execute(
            "SELECT raw_summary FROM conversation_summaries WHERE project_id = ? AND raw_summary IS NOT NULL LIMIT 1",
            (pid,)
        ).fetchone()
        if row and row[0]:
            fields = parse_proto_fields(row[0])
            for fn, wt, val in fields:
                if wt == 2 and is_workspace_submsg(val):
                    return val
    except Exception:
        pass
    u_bytes = plain_uri.encode("utf-8")
    return serialize_proto_fields([(1, 2, u_bytes), (2, 2, u_bytes)])

known_pid_bytes = set(p.lower().encode("ascii") for p in known_pids)
known_pid_bytes.add(b"outside-of-project")
target_pid_bytes = target_pid.encode("ascii")
target_enc_bytes = target_encoded_uri.encode("utf-8") if target_encoded_uri else b""
target_plain_bytes = target_plain_uri.encode("utf-8") if target_plain_uri else b""

def transform_proto_blob(blob, ws_submsg):
    try:
        fields = parse_proto_fields(blob)
    except Exception:
        return blob
    new_fields = []
    for fn, wt, val in fields:
        if wt == 2:
            val_lower = val.lower()
            if val_lower in known_pid_bytes:
                new_fields.append((fn, wt, target_pid_bytes))
            elif is_workspace_submsg(val):
                if ws_submsg:
                    new_fields.append((fn, wt, ws_submsg))
            elif val.startswith(b"file:///") and all(32 <= c <= 126 for c in val):
                if b"%3a" in val_lower:
                    if target_enc_bytes:
                        new_fields.append((fn, wt, target_enc_bytes))
                else:
                    if target_plain_bytes:
                        new_fields.append((fn, wt, target_plain_bytes))
            elif b"file:///" in val or any(p in val_lower for p in known_pid_bytes):
                new_fields.append((fn, wt, transform_proto_blob(val, ws_submsg)))
            else:
                new_fields.append((fn, wt, val))
        else:
            new_fields.append((fn, wt, val))
    return serialize_proto_fields(new_fields)

ws_submsg = b""
if target_plain_uri:
    u_b = target_plain_uri.encode("utf-8")
    ws_submsg = serialize_proto_fields([(1, 2, u_b), (2, 2, u_b)])

# 1. Aggiorna conversation_summaries.db
if os.path.exists(sum_db_path):
    try:
        conn = sqlite3.connect(sum_db_path)
        ws_submsg = find_template_workspace_submsg(conn, target_pid, target_plain_uri)
        row = conn.execute(
            "SELECT raw_summary FROM conversation_summaries WHERE lower(conversation_id) = ?",
            (cid,)
        ).fetchone()
        ws_json = json.dumps([target_encoded_uri] if target_encoded_uri else [])
        if row is not None:
            new_raw = transform_proto_blob(row[0], ws_submsg) if row[0] else None
            conn.execute(
                "UPDATE conversation_summaries SET project_id = ?, workspace_uris = ?, raw_summary = ? WHERE lower(conversation_id) = ?",
                (target_pid, ws_json, new_raw, cid)
            )
            try:
                conn.execute(
                    "UPDATE conversations_fts SET project = ?, workspace = ? WHERE lower(conversation_id) = ?",
                    (target_pid, target_encoded_uri, cid)
                )
            except Exception:
                pass
            conn.commit()
            updated_stores.append("conversation_summaries.db")
        conn.close()
    except Exception as e:
        updated_stores.append(f"err_sum_db:{e}")

# 2. Aggiorna agyhub_summaries_proto.pb (ricalcolando le lunghezze varint Protobuf)
if os.path.exists(pb_path):
    try:
        with open(pb_path, "rb") as f:
            pb_bytes = f.read()
        top_fields = parse_proto_fields(pb_bytes)
        cid_bytes = cid.encode("ascii")
        new_top = []
        changed_pb = False
        for fn, wt, val in top_fields:
            if wt == 2 and cid_bytes in val.lower():
                new_val = transform_proto_blob(val, ws_submsg)
                new_top.append((fn, wt, new_val))
                changed_pb = True
            else:
                new_top.append((fn, wt, val))
        if changed_pb:
            with open(pb_path, "wb") as f:
                f.write(serialize_proto_fields(new_top))
            updated_stores.append("agyhub_summaries_proto.pb")
    except Exception as e:
        updated_stores.append(f"err_pb:{e}")

# 3. Aggiorna trajectory_metadata_blob dentro conversations/<cid>.db
if os.path.exists(conv_db_path):
    try:
        c_conn = sqlite3.connect(conv_db_path)
        t_row = c_conn.execute("SELECT id, data FROM trajectory_metadata_blob").fetchall()
        changed_t = False
        for r_id, r_data in t_row:
            if r_data:
                new_t = transform_proto_blob(r_data, ws_submsg)
                if new_t != r_data:
                    c_conn.execute("UPDATE trajectory_metadata_blob SET data = ? WHERE id = ?", (new_t, r_id))
                    changed_t = True
        if changed_t:
            c_conn.commit()
            updated_stores.append("conversations/<cid>.db (trajectory_metadata_blob)")
        c_conn.close()
    except Exception as e:
        updated_stores.append(f"err_conv_db:{e}")

print(json.dumps(updated_stores))
`.trim();

    let updatedStores: string[] = [];
    try {
      const { stdout } = await execFileAsync('python', [
        '-c',
        pyMoveScript,
        cid,
        targetProjectId,
        targetEncodedUri,
        targetPlainUri,
        JSON.stringify(knownPids),
        sumDbPath,
        pbPath,
        convDbPath,
      ]);
      updatedStores = JSON.parse(stdout.trim()) as string[];
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updatedStores = [`fallback_override_only (${msg.slice(0, 80)})`];
    }

    const updatedProtoInPlace = updatedStores.includes(
      'agyhub_summaries_proto.pb'
    );
    this.invalidateCache();
    return { backupPath, updatedProtoInPlace, updatedStores };
  }

  /**
   * Trapianta il contenuto completo di una conversazione sorgente (`srcCid`) dentro una
   * conversazione destinazione "sentinella" (`dstCid`) creata nel progetto target,
   * replicando fedelmente l'algoritmo dello script `transplant_chat.py`:
   *
   * 1. Verifica che i file SQLite `conversations/<srcCid>.db` e `conversations/<dstCid>.db` esistano.
   * 2. Se `createBackup` è attivo, crea un backup completo sia della sorgente sia della destinazione
   *    nella cartella dedicata `~/.gemini/antigravity/backups/` (senza lasciare file `.db.backup_*` in `conversations/`).
   * 3. Copia le 5 tabelle SQLite (`steps`, `gen_metadata`, `executor_metadata`, `parent_references`, `battle_mode_infos`)
   *    da `<srcCid>.db` a `<dstCid>.db` utilizzando il modulo standard `sqlite3` di Python.
   * 4. Svuota `brain/<dstCid>/` e vi copia ricorsivamente tutti gli artefatti, `scratch/` e `transcript.jsonl` da `brain/<srcCid>/`.
   * 5. Aggiorna il titolo della barra laterale in `annotations/<dstCid>.pbtxt`.
   */
  public async transplantConversation(
    srcCid: string,
    dstCid: string,
    newTitle?: string,
    createBackup = true
  ): Promise<{
    backupPath?: string;
    copiedTables: string[];
    copiedBrainItems: number;
  }> {
    const srcDb = path.join(this.getConversationsDbDir(), `${srcCid}.db`);
    const dstDb = path.join(this.getConversationsDbDir(), `${dstCid}.db`);
    const srcBrain = path.join(this.getBrainPath(), srcCid);
    const dstBrain = path.join(this.getBrainPath(), dstCid);
    const srcAnnot = path.join(this.getAnnotationsDir(), `${srcCid}.pbtxt`);

    if (!fs.existsSync(srcDb)) {
      throw new Error(`Database sorgente non trovato: ${srcDb}`);
    }
    if (!fs.existsSync(dstDb)) {
      throw new Error(
        `Database destinazione non trovato: ${dstDb}. Crea prima una chat sentinella (es. inviando "hi") nel progetto di destinazione.`
      );
    }

    // 1. Crea il backup di sicurezza in ~/.gemini/antigravity/backups/
    let backupPath: string | undefined;
    if (createBackup) {
      backupPath = await this.backupConversation(
        dstCid,
        `transplant_from_${srcCid.slice(0, 8)}_to`
      );
      // Salva nello stesso backup anche una copia del DB sorgente per sicurezza
      await fs.promises.copyFile(
        srcDb,
        path.join(backupPath, `source_${srcCid}.db`)
      );
    }

    // 2. Trapianto delle 5 tabelle SQLite tramite Python standard library (`sqlite3`),
    // identico a `transplant_database_tables` in `transplant_chat.py`
    const pyScript = `
import sqlite3, sys, json
tables = ${JSON.stringify(TABLES_TO_COPY)}
src_conn = sqlite3.connect(sys.argv[1])
dst_conn = sqlite3.connect(sys.argv[2])
copied = []
for t in tables:
    chk = src_conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name=?", (t,)).fetchone()
    if not chk:
        continue
    cols = [c[1] for c in src_conn.execute(f"PRAGMA table_info({t})").fetchall()]
    cols_j = ", ".join(f'"{c}"' for c in cols)
    ph = ", ".join("?" for _ in cols)
    rows = src_conn.execute(f"SELECT {cols_j} FROM {t}").fetchall()
    dst_conn.execute(f"DELETE FROM {t}")
    dst_conn.executemany(f"INSERT INTO {t} ({cols_j}) VALUES ({ph})", rows)
    copied.append(f"{t} ({len(rows)})")
dst_conn.commit()
src_conn.close()
dst_conn.close()
print(json.dumps(copied))
`.trim();

    let copiedTables: string[] = [];
    try {
      const { stdout } = await execFileAsync('python', [
        '-c',
        pyScript,
        srcDb,
        dstDb,
      ]);
      copiedTables = JSON.parse(stdout.trim()) as string[];
    } catch {
      // Fallback diretto se `python` non è nel PATH: copia il file SQLite
      await fs.promises.copyFile(srcDb, dstDb);
      copiedTables = [' Full SQLite DB copied'];
    }

    // 3. Trapianto della cartella `brain/<srcCid>` -> `brain/<dstCid>`
    let copiedBrainItems = 0;
    if (fs.existsSync(srcBrain)) {
      await fs.promises.mkdir(dstBrain, { recursive: true });
      const existingDstItems = await fs.promises.readdir(dstBrain);
      for (const item of existingDstItems) {
        await fs.promises.rm(path.join(dstBrain, item), {
          recursive: true,
          force: true,
        });
      }

      const srcItems = await fs.promises.readdir(srcBrain);
      for (const item of srcItems) {
        const s = path.join(srcBrain, item);
        const d = path.join(dstBrain, item);
        await fs.promises.cp(s, d, { recursive: true });
        copiedBrainItems++;
      }
    }

    // 4. Aggiornamento del titolo in `annotations/<dstCid>.pbtxt`
    const { title: srcTitle } = await this.readAnnotationInfo(srcAnnot);
    const finalTitle = newTitle?.trim() || srcTitle || 'Transplanted Conversation';
    await this.updateConversationTitle(dstCid, finalTitle);
    this.invalidateCache();

    return {
      backupPath,
      copiedTables,
      copiedBrainItems,
    };
  }

  /**
   * Individua i file `.db.backup_*` nella cartella `conversations/` e le cartelle `*_backup_*`
   * nella cartella `brain/` generati in passato dallo script `transplant_chat.py`.
   */
  public async findLegacyBackups(): Promise<{
    dbBackups: string[];
    brainBackups: string[];
  }> {
    const dbBackups: string[] = [];
    const brainBackups: string[] = [];

    const convDir = this.getConversationsDbDir();
    if (fs.existsSync(convDir)) {
      try {
        const entries = await fs.promises.readdir(convDir, {
          withFileTypes: true,
        });
        for (const e of entries) {
          if (e.isFile() && /\.db\.backup_/i.test(e.name)) {
            dbBackups.push(path.join(convDir, e.name));
          }
        }
      } catch {
        // Ignora
      }
    }

    const brainDir = this.getBrainPath();
    if (fs.existsSync(brainDir)) {
      try {
        const entries = await fs.promises.readdir(brainDir, {
          withFileTypes: true,
        });
        for (const e of entries) {
          if (e.isDirectory() && /_backup_\d{8}_\d{6}$/i.test(e.name)) {
            brainBackups.push(path.join(brainDir, e.name));
          }
        }
      } catch {
        // Ignora
      }
    }

    return { dbBackups, brainBackups };
  }

  /**
   * Rimuove dal disco un elenco di file o cartelle di backup legacy.
   */
  public async removeLegacyBackups(pathsToRemove: string[]): Promise<number> {
    let removedCount = 0;
    for (const p of pathsToRemove) {
      if (fs.existsSync(p)) {
        try {
          await fs.promises.rm(p, { recursive: true, force: true });
          removedCount++;
        } catch {
          // Ignora errori sul singolo file
        }
      }
    }
    this.invalidateCache();
    return removedCount;
  }

  /**
   * Estrae il testo pulito inviato dall'utente rimuovendo i tag `<USER_REQUEST>...</USER_REQUEST>`
   * presenti negli step `USER_INPUT` del file `transcript.jsonl`.
   *
   * @param rawContent Contenuto grezzo dello step.
   */
  public extractUserRequestText(rawContent?: string): string {
    if (!rawContent) {
      return '';
    }
    const match = rawContent.match(
      /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i
    );
    if (match && match[1]) {
      return match[1].trim();
    }
    return rawContent.trim();
  }

  /**
   * Recupera e costruisce l'elenco completo di tutte le conversazioni di Antigravity:
   * - Unisce gli UUID presenti in `conversations/*.db`, `brain/*` e `annotations/*.pbtxt`.
   * - Legge il titolo ufficiale da `annotations/<cid>.pbtxt` (o genera un fallback `(Untitled) ...` dal primo prompt).
   * - Associa ogni conversazione al proprio Project (`projectId` e `projectName`), tenendo conto
   *   anche di eventuali spostamenti salvati in `antigravity_manager_overrides.json`.
   * - Identifica e annida i subagenti sotto la rispettiva conversazione padre.
   *
   * @param includeAllSubagents Se `true`, restituisce anche tutte le conversazioni dei subagenti
   *                            indipendentemente dall'impostazione `hideSubagentsInRoot` (utile per la vista inversa).
   */
  public async getConversations(
    includeAllSubagents = false
  ): Promise<ConversationSummary[]> {
    const allMap = await this.getAllConversationsMap();
    const config = vscode.workspace.getConfiguration('antigravityManager');
    const hideSubagents = config.get<boolean>('hideSubagentsInRoot', true);

    const result = Array.from(allMap.values()).filter((conv) => {
      if (!includeAllSubagents && hideSubagents && conv.isSubagent) {
        return false;
      }
      return true;
    });

    result.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return result;
  }

  /**
   * Restituisce la mappa completa `cid -> ConversationSummary` (con deduplicazione delle richieste concorrenti
   * e cache breve in memoria).
   */
  private async getAllConversationsMap(): Promise<
    Map<string, ConversationSummary>
  > {
    const now = Date.now();
    if (
      this.cachedAllConversationsPromise &&
      now - this.cachedAllConversationsAt < AntigravityDataService.CACHE_TTL_MS
    ) {
      return this.cachedAllConversationsPromise;
    }

    this.cachedAllConversationsAt = now;
    this.cachedAllConversationsPromise = this.scanAllConversationsMap().catch(
      (err) => {
        this.cachedAllConversationsPromise = null;
        throw err;
      }
    );
    return this.cachedAllConversationsPromise;
  }

  /**
   * Scansiona effettivamente il disco per costruire la mappa completa di tutte le conversazioni e subagenti.
   */
  private async scanAllConversationsMap(): Promise<
    Map<string, ConversationSummary>
  > {
    const brainPath = this.getBrainPath();
    const convDbDir = this.getConversationsDbDir();
    const annotDir = this.getAnnotationsDir();

    const projectsConfigMap = await this.readConfiguredProjectsMap();
    const knownProjectIds = new Set<string>(projectsConfigMap.keys());
    const protoSummaries = await this.parseAgyhubSummariesProto(knownProjectIds);
    const projectOverrides = await this.readProjectOverrides();

    const candidateIds = new Set<string>();

    // 1. Scansiona ~/.gemini/antigravity/conversations/*.db
    if (fs.existsSync(convDbDir)) {
      try {
        const dbEntries = await fs.promises.readdir(convDbDir, {
          withFileTypes: true,
        });
        for (const entry of dbEntries) {
          if (entry.isFile() && entry.name.endsWith('.db')) {
            const cid = entry.name.slice(0, -3);
            if (UUID_REGEX.test(cid)) {
              candidateIds.add(cid.toLowerCase());
            }
          }
        }
      } catch {
        // Ignora errori di lettura
      }
    }

    // 2. Scansiona ~/.gemini/antigravity/brain/<uuid>
    if (fs.existsSync(brainPath)) {
      try {
        const brainEntries = await fs.promises.readdir(brainPath, {
          withFileTypes: true,
        });
        for (const entry of brainEntries) {
          if (entry.isDirectory() && UUID_REGEX.test(entry.name)) {
            candidateIds.add(entry.name.toLowerCase());
          }
        }
      } catch {
        // Ignora errori di lettura
      }
    }

    // 3. Scansiona ~/.gemini/antigravity/annotations/<uuid>.pbtxt
    if (fs.existsSync(annotDir)) {
      try {
        const annotEntries = await fs.promises.readdir(annotDir, {
          withFileTypes: true,
        });
        for (const entry of annotEntries) {
          if (entry.isFile() && entry.name.endsWith('.pbtxt')) {
            const cid = entry.name.slice(0, -6);
            if (UUID_REGEX.test(cid)) {
              candidateIds.add(cid.toLowerCase());
            }
          }
        }
      } catch {
        // Ignora errori di lettura
      }
    }

    const allMap = new Map<string, ConversationSummary>();

    for (const cid of candidateIds) {
      const convFolder = path.join(brainPath, cid);
      const dbPath = path.join(convDbDir, `${cid}.db`);
      const annotationPath = path.join(annotDir, `${cid}.pbtxt`);
      const logsDir = path.join(convFolder, '.system_generated', 'logs');
      const transcriptPath = path.join(logsDir, 'transcript.jsonl');
      const fullTranscriptPath = path.join(logsDir, 'transcript_full.jsonl');

      let createdAt = new Date(0);
      let updatedAt = new Date(0);

      // Determina le date di creazione e modifica dai file su disco
      if (fs.existsSync(dbPath)) {
        try {
          const dbStat = await fs.promises.stat(dbPath);
          createdAt = dbStat.birthtime || dbStat.mtime;
          updatedAt = dbStat.mtime;
        } catch {
          // Ignora
        }
      } else if (fs.existsSync(convFolder)) {
        try {
          const folderStat = await fs.promises.stat(convFolder);
          createdAt = folderStat.birthtime || folderStat.mtime;
          updatedAt = folderStat.mtime;
        } catch {
          // Ignora
        }
      } else if (fs.existsSync(annotationPath)) {
        try {
          const annotStat = await fs.promises.stat(annotationPath);
          createdAt = annotStat.birthtime || annotStat.mtime;
          updatedAt = annotStat.mtime;
        } catch {
          // Ignora
        }
      }

      // Legge l'eventuale titolo esplicito da annotations/<cid>.pbtxt
      const { title: pbtxtTitle, rawContent: rawAnnotationContent } =
        await this.readAnnotationInfo(annotationPath);

      const protoInfo = protoSummaries.get(cid.toLowerCase());
      let isSubagent = Boolean(protoInfo?.isSubagentInProto);
      let parentId: string | undefined;
      let firstPromptSnippet = '';
      let stepCount = 0;
      let inputTokens = 0;
      let cacheReadTokens = 0;
      let outputTokens = 0;

      // Se esiste transcript.jsonl, conta gli step, somma i token, verifica se è un subagente e recupera il primo prompt
      if (fs.existsSync(transcriptPath)) {
        try {
          const tStat = await fs.promises.stat(transcriptPath);
          if (tStat.mtime > updatedAt) {
            updatedAt = tStat.mtime;
          }
          const content = await fs.promises.readFile(transcriptPath, 'utf-8');
          const lines: string[] = content
            .split(/\r?\n/)
            .map((l: string) => l.trim())
            .filter((l: string) => l.length > 0);
          stepCount = lines.length;

          for (let idx = 0; idx < lines.length; idx++) {
            try {
              const step = JSON.parse(lines[idx]) as TranscriptStep;
              if (
                typeof step.input_tokens === 'number' &&
                Number.isFinite(step.input_tokens) &&
                step.input_tokens > 0
              ) {
                inputTokens += step.input_tokens;
              }
              if (
                typeof step.cache_read_tokens === 'number' &&
                Number.isFinite(step.cache_read_tokens) &&
                step.cache_read_tokens > 0
              ) {
                cacheReadTokens += step.cache_read_tokens;
              }
              if (
                typeof step.output_tokens === 'number' &&
                Number.isFinite(step.output_tokens) &&
                step.output_tokens > 0
              ) {
                outputTokens += step.output_tokens;
              }
              const stepIdx = step.step_index ?? idx;
              if (stepIdx === 0 && step.created_at) {
                const parsedDate = new Date(step.created_at);
                if (!isNaN(parsedDate.getTime())) {
                  createdAt = parsedDate;
                }
              }

              // Rileva se lo step 0 è un messaggio di sistema inviato da una conversazione padre a un subagente
              if (
                stepIdx === 0 &&
                step.source === 'SYSTEM' &&
                step.type === 'SYSTEM_MESSAGE' &&
                step.content
              ) {
                const senderMatch = step.content.match(
                  /sender=([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/
                );
                if (senderMatch && senderMatch[1]) {
                  isSubagent = true;
                  parentId = senderMatch[1];
                }
                const taskMatch = step.content.match(
                  /priority=\S+\s+content=([\s\S]*?)(?:<\/SYSTEM_MESSAGE>|$)/
                );
                if (taskMatch && taskMatch[1]) {
                  firstPromptSnippet = taskMatch[1]
                    .replace(/\s+/g, ' ')
                    .trim();
                }
              }

              // Estrae il primo prompt dell'utente come fallback per le conversazioni senza titolo in .pbtxt
              if (
                !firstPromptSnippet &&
                (step.type === 'USER_INPUT' ||
                  step.source === 'USER_EXPLICIT') &&
                step.content
              ) {
                const cleanPrompt = this.extractUserRequestText(step.content)
                  .replace(/\s+/g, ' ')
                  .trim();
                if (cleanPrompt) {
                  firstPromptSnippet = cleanPrompt;
                }
              }
            } catch {
              // Ignora righe JSON malformate
            }
          }
        } catch {
          // Ignora errori di lettura del transcript
        }
      }

      // Costruisce il titolo da mostrare nella TreeView
      let displayTitle: string;
      const hasExplicitTitle = Boolean(pbtxtTitle);

      if (pbtxtTitle) {
        displayTitle = pbtxtTitle;
        // Una conversazione dotata di titolo esplicito in annotations/<cid>.pbtxt è sempre una conversazione utente principale
        isSubagent = false;
      } else if (isSubagent) {
        const snip = firstPromptSnippet
          ? firstPromptSnippet.slice(0, 45) +
            (firstPromptSnippet.length > 45 ? '...' : '')
          : cid.slice(0, 8);
        displayTitle = `[Subagent] ${snip}`;
      } else if (firstPromptSnippet) {
        const snip =
          firstPromptSnippet.length > 55
            ? `${firstPromptSnippet.slice(0, 52)}...`
            : firstPromptSnippet;
        displayTitle = `(Untitled) ${snip}`;
      } else {
        displayTitle = `(Untitled) ${cid.slice(0, 8)}`;
      }

      // Risolve il projectId dando priorità a eventuali spostamenti manuali (projectOverrides)
      let projectId =
        projectOverrides[cid.toLowerCase()] || protoInfo?.projectId;
      if (!projectId && protoInfo?.workspaceUri) {
        const normUri = decodeURIComponent(protoInfo.workspaceUri).toLowerCase();
        for (const [pid, pCfg] of projectsConfigMap.entries()) {
          if (
            pCfg.folderUris.some(
              (u: string) => decodeURIComponent(u).toLowerCase() === normUri
            )
          ) {
            projectId = pid;
            break;
          }
        }
      }
      if (!projectId) {
        projectId = 'outside-of-project';
      }

      const projectMeta =
        projectId !== 'outside-of-project'
          ? projectsConfigMap.get(projectId)
          : undefined;

      // Legge gli artefatti nella radice di brain/<cid> e gli scratch files in brain/<cid>/scratch
      const artifacts = await this.readArtifactsInDir(convFolder, false);
      const scratchDir = path.join(convFolder, 'scratch');
      const scratchFiles = await this.readArtifactsInDir(scratchDir, true);

      const tokenUsage: TokenUsageSummary = {
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalTokens: inputTokens + cacheReadTokens + outputTokens,
      };

      allMap.set(cid, {
        id: cid,
        title: displayTitle,
        hasExplicitTitle,
        projectId,
        projectName: projectMeta?.name,
        workspaceUri: protoInfo?.workspaceUri,
        isSubagent,
        parentId,
        subagents: [],
        folderPath: convFolder,
        dbPath,
        annotationPath,
        transcriptPath,
        fullTranscriptPath,
        rawAnnotationContent,
        createdAt,
        updatedAt,
        stepCount,
        tokenUsage,
        totalTokensWithSubagents: tokenUsage.totalTokens,
        artifacts,
        scratchFiles,
      });
    }

    // Collega ogni subagente alla lista `subagents` della conversazione padre
    for (const conv of allMap.values()) {
      if (conv.isSubagent && conv.parentId && allMap.has(conv.parentId)) {
        const parent = allMap.get(conv.parentId)!;
        parent.subagents.push(conv);
        conv.parentTitle = parent.title;
      }
    }

    // Propaga projectId e projectName dalla conversazione padre ai subagenti (anche annidati su più livelli),
    // così anche dopo uno spostamento del padre i subagenti risultano coerenti col progetto del padre
    // (a meno che il subagente stesso non abbia un override manuale esplicito).
    let changedInheritance = true;
    let guardPasses = 0;
    while (changedInheritance && guardPasses < 5) {
      changedInheritance = false;
      guardPasses++;
      for (const conv of allMap.values()) {
        if (conv.isSubagent && conv.parentId && allMap.has(conv.parentId)) {
          const hasExplicitOverride = Object.prototype.hasOwnProperty.call(
            projectOverrides,
            conv.id.toLowerCase()
          );
          if (hasExplicitOverride) {
            continue;
          }
          const parent = allMap.get(conv.parentId)!;
          const nextProjectId = parent.projectId || 'outside-of-project';
          const nextProjectName =
            nextProjectId !== 'outside-of-project'
              ? parent.projectName
              : undefined;
          if (
            conv.projectId !== nextProjectId ||
            conv.projectName !== nextProjectName
          ) {
            conv.projectId = nextProjectId;
            conv.projectName = nextProjectName;
            changedInheritance = true;
          }
        }
      }
    }

    // Ordina i subagenti di ciascuna conversazione dal più recente e calcola il totale token inclusi i subagenti
    for (const conv of allMap.values()) {
      conv.subagents.sort(
        (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()
      );
    }
    for (const conv of allMap.values()) {
      conv.totalTokensWithSubagents = this.computeTotalTokensWithSubagents(
        conv,
        new Set<string>()
      );
    }

    return allMap;
  }

  /**
   * Legge i file artefatto o scratch presenti in una directory, ignorando i file nascosti
   * e i file di metadati generati automaticamente da Antigravity (`.metadata.json`, `.resolved`).
   *
   * @param dirPath Percorso della directory da leggere (`brain/<cid>` o `brain/<cid>/scratch`).
   * @param isScratch `true` se si tratta della sottocartella `scratch/`.
   */
  private async readArtifactsInDir(
    dirPath: string,
    isScratch: boolean
  ): Promise<ArtifactInfo[]> {
    if (!fs.existsSync(dirPath)) {
      return [];
    }

    const result: ArtifactInfo[] = [];
    try {
      const entries = await fs.promises.readdir(dirPath, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) {
          continue;
        }
        if (
          entry.name.endsWith('.metadata.json') ||
          entry.name.includes('.resolved')
        ) {
          continue;
        }
        const fullPath = path.join(dirPath, entry.name);
        const stat = await fs.promises.stat(fullPath);
        result.push({
          name: entry.name,
          filePath: fullPath,
          updatedAt: stat.mtime,
          isScratch,
        });
      }
    } catch {
      // Ignora errori di lettura
    }

    result.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return result;
  }

  /**
   * Legge tutti gli step di una conversazione dal file `transcript.jsonl`.
   * Se uno step presenta `truncated_fields` e l'opzione `useFullTranscript` è attiva,
   * recupera automaticamente la riga corrispondente non troncata da `transcript_full.jsonl`.
   *
   * @param conversation Riepilogo della conversazione di cui caricare gli step.
   */
  public async getConversationSteps(
    conversation: ConversationSummary
  ): Promise<TranscriptStep[]> {
    if (!fs.existsSync(conversation.transcriptPath)) {
      return [];
    }

    const config = vscode.workspace.getConfiguration('antigravityManager');
    const useFullTranscript = config.get<boolean>('useFullTranscript', true);

    const rawCompact = await fs.promises.readFile(
      conversation.transcriptPath,
      'utf-8'
    );
    const compactLines: string[] = rawCompact
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter((l: string) => l.length > 0);

    let fullLines: string[] | null = null;

    const steps: TranscriptStep[] = [];
    for (let i = 0; i < compactLines.length; i++) {
      try {
        let step = JSON.parse(compactLines[i]) as TranscriptStep;
        if (
          useFullTranscript &&
          step.truncated_fields &&
          step.truncated_fields.length > 0 &&
          fs.existsSync(conversation.fullTranscriptPath)
        ) {
          if (fullLines === null) {
            const rawFull = await fs.promises.readFile(
              conversation.fullTranscriptPath,
              'utf-8'
            );
            fullLines = rawFull
              .split(/\r?\n/)
              .map((l: string) => l.trim())
              .filter((l: string) => l.length > 0);
          }
          const fullLine = fullLines[i];
          if (fullLine) {
            step = JSON.parse(fullLine) as TranscriptStep;
          }
        }
        steps.push(step);
      } catch {
        // Ignora righe JSON non valide
      }
    }

    return steps;
  }

  /**
   * Restituisce tutti i Projects di Antigravity (letti da `~/.gemini/config/projects/*.json`
   * più eventuali cartelle aggiuntive configurate dall'utente), associando a ciascun progetto
   * le proprie conversazioni e le eventuali customizzazioni `.agents/`.
   */
  public async getProjects(): Promise<ProjectInfo[]> {
    const now = Date.now();
    if (
      this.cachedProjectsPromise &&
      now - this.cachedProjectsAt < AntigravityDataService.CACHE_TTL_MS
    ) {
      return this.cachedProjectsPromise;
    }

    this.cachedProjectsAt = now;
    this.cachedProjectsPromise = this.scanProjects().catch((err) => {
      this.cachedProjectsPromise = null;
      throw err;
    });
    return this.cachedProjectsPromise;
  }

  /**
   * Costruisce l'elenco ordinato dei `ProjectInfo` leggendo da disco.
   */
  private async scanProjects(): Promise<ProjectInfo[]> {
    const projectsConfigMap = await this.readConfiguredProjectsMap();
    const [allConversations, allConversationsWithSubagents] = await Promise.all([
      this.getConversations(false),
      this.getConversations(true),
    ]);

    // Raggruppa le conversazioni visibili per projectId
    const byProjectId = new Map<string, ConversationSummary[]>();
    for (const conv of allConversations) {
      if (conv.projectId && conv.projectId !== 'outside-of-project') {
        const list = byProjectId.get(conv.projectId) || [];
        list.push(conv);
        byProjectId.set(conv.projectId, list);
      }
    }

    // Conta anche eventuali subagenti associati al progetto (indipendentemente da hideSubagentsInRoot)
    const totalAssociatedByProjectId = new Map<string, number>();
    for (const conv of allConversationsWithSubagents) {
      if (conv.projectId && conv.projectId !== 'outside-of-project') {
        totalAssociatedByProjectId.set(
          conv.projectId,
          (totalAssociatedByProjectId.get(conv.projectId) || 0) + 1
        );
      }
    }

    const projects: ProjectInfo[] = [];
    const seenFolderPaths = new Set<string>();

    // 1. Costruisce i ProjectInfo per i progetti ufficiali di Antigravity configurati in ~/.gemini/config/projects/*.json
    for (const [id, cfg] of projectsConfigMap.entries()) {
      const convs = byProjectId.get(id) || [];
      const totalAssociated = totalAssociatedByProjectId.get(id) || 0;
      const isEmpty = convs.length === 0 && totalAssociated === 0;
      const customizationFiles: string[] = [];
      const seenCustFiles = new Set<string>();
      let updatedAt = new Date(0);

      if (convs.length > 0) {
        updatedAt = convs[0].updatedAt;
      }

      // Scansiona TUTTE le cartelle associate al progetto (folderPaths derivate da tutti i folderUris)
      for (const folderP of cfg.folderPaths) {
        if (!folderP || !fs.existsSync(folderP)) {
          continue;
        }
        seenFolderPaths.add(this.normalizeFsKey(folderP));
        try {
          const stat = await fs.promises.stat(folderP);
          if (stat.mtime > updatedAt) {
            updatedAt = stat.mtime;
          }
          await this.collectWorkspaceCustomizationFiles(
            folderP,
            customizationFiles,
            seenCustFiles
          );
        } catch {
          // Ignora errori sul filesystem
        }
      }

      const hasAgentsCustomization = customizationFiles.length > 0;

      projects.push({
        id,
        name: cfg.name,
        configFilePath: cfg.configFilePath,
        folderPath: cfg.folderPath,
        folderPaths: cfg.folderPaths,
        folderUris: cfg.folderUris,
        source: 'antigravity-config',
        hasAgentsCustomization,
        customizationFiles,
        conversations: convs,
        isEmpty,
        updatedAt,
      });
    }

    // 2. Aggiunge eventuali cartelle progetto extra configurate manualmente dall'utente in VS Code
    const config = vscode.workspace.getConfiguration('antigravityManager');
    const additionalPaths = config.get<string[]>('additionalProjectPaths', []);
    for (const customPath of additionalPaths) {
      if (!customPath || !fs.existsSync(customPath)) {
        continue;
      }
      const normalized = this.normalizeFsKey(customPath);
      if (!seenFolderPaths.has(normalized)) {
        seenFolderPaths.add(normalized);
        const customConvs = byProjectId.get(customPath) || [];
        const customTotal = totalAssociatedByProjectId.get(customPath) || 0;
        const info = await this.inspectCustomProjectFolder(
          customPath,
          'custom',
          customConvs,
          customConvs.length === 0 && customTotal === 0
        );
        if (info) {
          projects.push(info);
        }
      }
    }

    // Ordina i progetti: prima quelli con conversazioni attive (dal più recente), poi gli altri
    projects.sort((a, b) => {
      if (a.conversations.length > 0 && b.conversations.length === 0) {
        return -1;
      }
      if (a.conversations.length === 0 && b.conversations.length > 0) {
        return 1;
      }
      const aLatest =
        a.conversations.length > 0
          ? a.conversations[0].updatedAt.getTime()
          : a.updatedAt.getTime();
      const bLatest =
        b.conversations.length > 0
          ? b.conversations[0].updatedAt.getTime()
          : b.updatedAt.getTime();
      return bLatest - aLatest;
    });

    return projects;
  }

  /**
   * Formatta un conteggio di token in forma compatta leggibile (es. `850`, `14.6k`, `125k`, `1.25M`).
   */
  public formatCompactTokenCount(tokens: number): string {
    if (!Number.isFinite(tokens) || tokens <= 0) {
      return '0';
    }
    if (tokens < 1_000) {
      return `${Math.round(tokens)}`;
    }
    if (tokens < 1_000_000) {
      const k = tokens / 1_000;
      return `${k.toFixed(k >= 100 ? 0 : 1).replace(/\.0$/, '')}k`;
    }
    const m = tokens / 1_000_000;
    return `${m.toFixed(m >= 10 ? 1 : 2).replace(/\.?0+$/, '')}M`;
  }

  /**
   * Calcola ricorsivamente il totale dei token di una conversazione includendo eventuali subagenti annidati.
   */
  private computeTotalTokensWithSubagents(
    conv: ConversationSummary,
    visited: Set<string>
  ): number {
    if (visited.has(conv.id)) {
      return 0;
    }
    visited.add(conv.id);
    let total = conv.tokenUsage.totalTokens;
    for (const sub of conv.subagents) {
      total += this.computeTotalTokensWithSubagents(sub, visited);
    }
    return total;
  }

  /**
   * Ispettore per una cartella progetto personalizzata aggiunta dall'utente.
   */
  private async inspectCustomProjectFolder(
    folderPath: string,
    source: 'scratch' | 'custom',
    conversations: ConversationSummary[] = [],
    isEmpty = conversations.length === 0
  ): Promise<ProjectInfo | null> {
    try {
      const stat = await fs.promises.stat(folderPath);
      if (!stat.isDirectory()) {
        return null;
      }

      const customizationFiles: string[] = [];
      await this.collectWorkspaceCustomizationFiles(
        folderPath,
        customizationFiles,
        new Set<string>()
      );
      const hasAgentsCustomization = customizationFiles.length > 0;

      return {
        id: folderPath,
        name: path.basename(folderPath),
        folderPath,
        folderPaths: [folderPath],
        folderUris: [vscode.Uri.file(folderPath).toString()],
        source,
        hasAgentsCustomization,
        customizationFiles,
        conversations,
        isEmpty,
        updatedAt:
          conversations.length > 0 ? conversations[0].updatedAt : stat.mtime,
      };
    } catch {
      return null;
    }
  }

  /**
   * Normalizza un percorso sul filesystem per confronti e deduplicazione
   * (case-insensitive su Windows, case-sensitive su POSIX).
   */
  private normalizeFsKey(fsPath: string): string {
    const resolved = path.resolve(fsPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  /**
   * Aggiunge un file alla lista `outFiles` evitando duplicati sul percorso risolto.
   */
  private addUniqueFileIfExists(
    filePath: string,
    outFiles: string[],
    seenFiles: Set<string>
  ): void {
    if (!fs.existsSync(filePath)) {
      return;
    }
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        return;
      }
      const key = this.normalizeFsKey(filePath);
      if (!seenFiles.has(key)) {
        seenFiles.add(key);
        outFiles.push(filePath);
      }
    } catch {
      // Ignora errori di accesso sul singolo file
    }
  }

  /**
   * Scansiona una singola cartella di workspace/progetto raccogliendo:
   * 1. Regole poste nella radice della cartella (`AGENTS.md`, `GEMINI.md`).
   * 2. Customizzazioni nelle directory ufficiali di Antigravity (`.agents`, `.agent`, `_agents`, `_agent`)
   *    fino a profondità massima di 2 livelli.
   */
  private async collectWorkspaceCustomizationFiles(
    folderPath: string,
    outFiles: string[],
    seenFiles: Set<string>
  ): Promise<void> {
    const rootRuleNames = ['AGENTS.md', 'GEMINI.md'];
    for (const ruleName of rootRuleNames) {
      this.addUniqueFileIfExists(
        path.join(folderPath, ruleName),
        outFiles,
        seenFiles
      );
    }

    const customizationDotDirs = ['.agents', '.agent', '_agents', '_agent'];
    for (const dirName of customizationDotDirs) {
      const dotDir = path.join(folderPath, dirName);
      if (fs.existsSync(dotDir)) {
        await this.collectFilesRecursive(dotDir, outFiles, 2, seenFiles);
      }
    }
  }

  /**
   * Raccoglie ricorsivamente i file presenti in una directory fino a una profondità massima (`maxDepth`),
   * ignorando file nascosti e copie di archivio `.bak`.
   */
  private async collectFilesRecursive(
    dirPath: string,
    outFiles: string[],
    maxDepth: number,
    seenFiles = new Set<string>()
  ): Promise<void> {
    if (maxDepth < 0 || !fs.existsSync(dirPath)) {
      return;
    }
    try {
      const entries = await fs.promises.readdir(dirPath, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.endsWith('.bak')) {
          continue;
        }
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isFile()) {
          const key = this.normalizeFsKey(fullPath);
          if (!seenFiles.has(key)) {
            seenFiles.add(key);
            outFiles.push(fullPath);
          }
        } else if (entry.isDirectory()) {
          await this.collectFilesRecursive(
            fullPath,
            outFiles,
            maxDepth - 1,
            seenFiles
          );
        }
      }
    } catch {
      // Ignora errori di accesso
    }
  }

  /**
   * Individua tra le cartelle di un progetto (`candidateFolders`) quella che contiene `filePath`
   * (usando il match di prefisso più specifico), così da calcolare sempre un percorso relativo pulito
   * anche quando il progetto ha più `folderUris`.
   */
  public resolveOwningFolderPath(
    candidateFolders: string[],
    filePath: string
  ): string {
    const normTarget = this.normalizeFsKey(filePath);
    let bestMatch = '';
    let bestLen = -1;

    for (const folder of candidateFolders) {
      if (!folder) {
        continue;
      }
      const normFolder = this.normalizeFsKey(folder);
      const prefix = normFolder.endsWith(path.sep)
        ? normFolder
        : normFolder + path.sep;
      if (normTarget === normFolder || normTarget.startsWith(prefix)) {
        if (normFolder.length > bestLen) {
          bestLen = normFolder.length;
          bestMatch = folder;
        }
      }
    }

    return bestMatch || candidateFolders[0] || '';
  }

  /**
   * Raccoglie tutte le regole e skill globali dell'utente definite in `~/.gemini/`:
   * - `~/.gemini/AGENTS.md` e `~/.gemini/GEMINI.md`
   * - eventuali `~/.gemini/{.agents,.agent,_agents,_agent}` (fino a 2 livelli)
   * - `~/.gemini/config/{AGENTS.md,GEMINI.md,rules.json,skills.json,workflows.json}`
   * - `~/.gemini/config/{rules,skills,workflows,global_workflows,agents}` (fino a 2 livelli da `config/`)
   * - eventuali `~/.gemini/antigravity/{rules,skills,global_workflows}` (fino a 2 livelli)
   */
  public async getGlobalCustomizationFiles(): Promise<CustomizationFileInfo[]> {
    const geminiHome = this.getGeminiHomeDir();
    if (!fs.existsSync(geminiHome)) {
      return [];
    }

    const rawFiles: string[] = [];
    const seenFiles = new Set<string>();

    // 1. Regole globali nella radice ~/.gemini/ e dot-dirs globali
    await this.collectWorkspaceCustomizationFiles(
      geminiHome,
      rawFiles,
      seenFiles
    );

    // 2. Configurazioni globali ufficiali in ~/.gemini/config/ (escludendo projects/*.json e config.json di stato)
    const globalConfigDir = path.join(geminiHome, 'config');
    if (fs.existsSync(globalConfigDir)) {
      const rootConfigFiles = [
        'AGENTS.md',
        'GEMINI.md',
        'rules.json',
        'skills.json',
        'workflows.json',
      ];
      for (const fname of rootConfigFiles) {
        this.addUniqueFileIfExists(
          path.join(globalConfigDir, fname),
          rawFiles,
          seenFiles
        );
      }

      const globalSubdirs = [
        'rules',
        'skills',
        'workflows',
        'global_workflows',
        'agents',
      ];
      for (const sub of globalSubdirs) {
        const subPath = path.join(globalConfigDir, sub);
        if (fs.existsSync(subPath)) {
          // maxDepth = 1 equivale a 2 livelli complessivi rispetto a config/ (es. skills/<name>/SKILL.md)
          await this.collectFilesRecursive(subPath, rawFiles, 1, seenFiles);
        }
      }
    }

    // 3. Eventuali cartelle globali legacy sotto AppData (~/.gemini/antigravity/{rules,skills,global_workflows})
    const appData = this.getAppDataPath();
    if (fs.existsSync(appData)) {
      for (const sub of ['rules', 'skills', 'global_workflows']) {
        const subPath = path.join(appData, sub);
        if (fs.existsSync(subPath)) {
          await this.collectFilesRecursive(subPath, rawFiles, 1, seenFiles);
        }
      }
    }

    const items: CustomizationFileInfo[] = [];
    for (const filePath of rawFiles) {
      try {
        const stat = await fs.promises.stat(filePath);
        const ownerRoot = this.resolveOwningFolderPath(
          [globalConfigDir, appData, geminiHome],
          filePath
        );
        const relativePath = ownerRoot
          ? path.relative(ownerRoot, filePath)
          : path.basename(filePath);

        items.push({
          name: path.basename(filePath),
          relativePath,
          filePath,
          sourceFolderPath: ownerRoot || geminiHome,
          updatedAt: stat.mtime,
          isGlobal: true,
          project: undefined,
        });
      } catch {
        // Ignora file non più accessibili
      }
    }

    items.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return items;
  }

  /**
   * Restituisce tutti i file di customizzazione (sia globali in `~/.gemini/` sia locali di tutti i progetti),
   * arricchiti con data di modifica (`mtime`), cartella sorgente e riferimento opzionale al `ProjectInfo`,
   * ordinati dal più recentemente modificato.
   */
  public async getAllCustomizationFiles(): Promise<CustomizationFileInfo[]> {
    const [projects, globalItems] = await Promise.all([
      this.getProjects(),
      this.getGlobalCustomizationFiles(),
    ]);
    const items: CustomizationFileInfo[] = [...globalItems];

    for (const project of projects) {
      for (const filePath of project.customizationFiles) {
        try {
          const stat = await fs.promises.stat(filePath);
          const sourceFolderPath = this.resolveOwningFolderPath(
            project.folderPaths,
            filePath
          );
          const relativePath = sourceFolderPath
            ? path.relative(sourceFolderPath, filePath)
            : path.basename(filePath);
          items.push({
            name: path.basename(filePath),
            relativePath,
            filePath,
            sourceFolderPath,
            updatedAt: stat.mtime,
            isGlobal: false,
            project,
          });
        } catch {
          // Ignora file non più accessibili
        }
      }
    }

    items.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return items;
  }

  /**
   * Scansiona `~/.gemini/antigravity/backups/` e restituisce tutti gli snapshot di backup salvati,
   * risolvendo il progetto associato (dal `manifest.json` oppure tramite conversazioni/store correnti)
   * ed elencando i file ispezionabili al loro interno.
   */
  public async getBackups(): Promise<BackupInfo[]> {
    const backupsDir = this.getBackupsDir();
    if (!fs.existsSync(backupsDir)) {
      return [];
    }

    const [allConvMap, projectsMap, overrides] = await Promise.all([
      this.getAllConversationsMap(),
      this.readConfiguredProjectsMap(),
      this.readProjectOverrides(),
    ]);
    const protoMap = await this.parseAgyhubSummariesProto(
      new Set<string>(projectsMap.keys())
    );

    const results: BackupInfo[] = [];

    try {
      const entries = await fs.promises.readdir(backupsDir, {
        withFileTypes: true,
      });

      for (const entry of entries) {
        if (!entry.isDirectory()) {
          continue;
        }
        const folderPath = path.join(backupsDir, entry.name);
        const manifestPath = path.join(folderPath, 'manifest.json');

        let createdAt = new Date(0);
        try {
          const folderStat = await fs.promises.stat(folderPath);
          createdAt = folderStat.mtime;
        } catch {
          // Ignora
        }

        let conversationId: string | undefined;
        let title = entry.name;
        let operation = 'backup';
        let projectId: string | undefined;
        let projectName: string | undefined;
        let backedUpItems: string[] = [];

        // Parsing fallback dal nome cartella <YYYYMMDD_HHMMSS>_<op>_<shortCid>
        const folderMatch = entry.name.match(
          /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_(.+)_([0-9a-fA-F]{8})$/
        );
        if (folderMatch) {
          const [, y, mo, d, h, mi, s, opLabel] = folderMatch;
          const parsedTs = new Date(
            Number(y),
            Number(mo) - 1,
            Number(d),
            Number(h),
            Number(mi),
            Number(s)
          );
          if (!isNaN(parsedTs.getTime())) {
            createdAt = parsedTs;
          }
          operation = opLabel;
        }

        if (fs.existsSync(manifestPath)) {
          try {
            const rawManifest = await fs.promises.readFile(
              manifestPath,
              'utf-8'
            );
            const parsed = JSON.parse(rawManifest) as {
              created_at?: string;
              operation?: string;
              conversation_id?: string;
              title?: string;
              project_id?: string;
              project_name?: string;
              backed_up_items?: string[];
            };
            if (parsed.created_at) {
              const dt = new Date(parsed.created_at);
              if (!isNaN(dt.getTime())) {
                createdAt = dt;
              }
            }
            if (parsed.operation) {
              operation = parsed.operation;
            }
            if (parsed.conversation_id) {
              conversationId = parsed.conversation_id.toLowerCase();
            }
            if (parsed.title) {
              title = parsed.title;
            }
            if (parsed.project_id) {
              projectId = parsed.project_id;
            }
            if (parsed.project_name) {
              projectName = parsed.project_name;
            }
            if (Array.isArray(parsed.backed_up_items)) {
              backedUpItems = parsed.backed_up_items;
            }
          } catch {
            // Ignora manifest malformato
          }
        }

        // Se il manifest non conteneva ancora il progetto (es. backup creati da versioni precedenti),
        // tenta di risolverlo tramite conversationId nelle conversazioni attive o negli store Protobuf/override
        if (conversationId && (!projectName && (!projectId || projectId === 'outside-of-project'))) {
          const liveConv = allConvMap.get(conversationId);
          if (liveConv?.projectId && liveConv.projectId !== 'outside-of-project') {
            projectId = liveConv.projectId;
            projectName = liveConv.projectName;
          } else {
            const resolvedPid =
              overrides[conversationId] || protoMap.get(conversationId)?.projectId;
            if (resolvedPid && resolvedPid !== 'outside-of-project') {
              projectId = resolvedPid;
              projectName = projectsMap.get(resolvedPid)?.name;
            }
          }
        } else if (projectId && projectId !== 'outside-of-project' && !projectName) {
          projectName = projectsMap.get(projectId)?.name;
        }

        if (!projectId) {
          projectId = 'outside-of-project';
        }

        // Raccoglie i file testuali/artefatti ispezionabili dentro la cartella del backup
        const inspectableFiles: Array<{
          label: string;
          filePath: string;
          updatedAt: Date;
        }> = [];
        await this.collectBackupInspectableFiles(
          folderPath,
          folderPath,
          inspectableFiles
        );

        results.push({
          folderName: entry.name,
          folderPath,
          conversationId,
          title,
          operation,
          createdAt,
          projectId,
          projectName,
          backedUpItems,
          inspectableFiles,
        });
      }
    } catch {
      // Ignora errori di accesso alla directory backups
    }

    results.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return results;
  }

  /**
   * Raccoglie i file leggibili/utili all'interno di una cartella di backup (`manifest.json`, `.pbtxt`,
   * artefatti e `scratch/` dentro `brain/`), escludendo file binari `.db`, `.bak` e `.system_generated`.
   */
  private async collectBackupInspectableFiles(
    rootBackupDir: string,
    currentDir: string,
    out: Array<{ label: string; filePath: string; updatedAt: Date }>
  ): Promise<void> {
    if (!fs.existsSync(currentDir)) {
      return;
    }
    try {
      const entries = await fs.promises.readdir(currentDir, {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) {
          continue;
        }
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          await this.collectBackupInspectableFiles(rootBackupDir, fullPath, out);
        } else if (entry.isFile()) {
          if (
            entry.name.endsWith('.db') ||
            entry.name.endsWith('.bak') ||
            entry.name.endsWith('.metadata.json') ||
            entry.name.includes('.resolved')
          ) {
            continue;
          }
          const stat = await fs.promises.stat(fullPath);
          const rel = path
            .relative(rootBackupDir, fullPath)
            .replace(/\\/g, '/');
          out.push({
            label: rel,
            filePath: fullPath,
            updatedAt: stat.mtime,
          });
        }
      }
    } catch {
      // Ignora errori sul singolo file
    }
  }

  /**
   * Elimina una specifica cartella di backup presente in `~/.gemini/antigravity/backups/`.
   */
  public async deleteBackup(backupFolderPath: string): Promise<void> {
    const backupsRoot = path.resolve(this.getBackupsDir());
    const targetResolved = path.resolve(backupFolderPath);
    if (
      !targetResolved.toLowerCase().startsWith(backupsRoot.toLowerCase() + path.sep)
    ) {
      throw new Error(
        'Percorso backup non valido o esterno alla cartella backups.'
      );
    }
    if (fs.existsSync(targetResolved)) {
      await fs.promises.rm(targetResolved, { recursive: true, force: true });
    }
    this.invalidateCache();
  }

  /**
   * Individua le eventuali sottocartelle interne create da Antigravity sotto
   * `~/.gemini/antigravity/projects/` che appartengono esclusivamente a `project`
   * (non condivise con nessun altro progetto configurato).
   *
   * Garantisce per costruzione che NESSUNA cartella esterna a `~/.gemini/antigravity/projects/`
   * (es. repository Git dell'utente in `c:\work\git\...`) possa mai essere inclusa.
   */
  public getInternalProjectFoldersToRemove(
    project: ProjectInfo,
    allProjects: ProjectInfo[]
  ): string[] {
    const internalRoot = path.resolve(this.getInternalProjectsDir());
    const normInternalRootPrefix =
      this.normalizeFsKey(internalRoot) + path.sep;

    const otherProjectPaths = allProjects
      .filter((p) => p.id !== project.id)
      .flatMap((p) => p.folderPaths)
      .filter((fp) => Boolean(fp))
      .map((fp) => this.normalizeFsKey(path.resolve(fp)));

    const result: string[] = [];
    const seen = new Set<string>();

    for (const fp of project.folderPaths) {
      if (!fp) {
        continue;
      }
      const resolvedFp = path.resolve(fp);
      const normFp = this.normalizeFsKey(resolvedFp);

      // Deve trovarsi strettamente dentro ~/.gemini/antigravity/projects/<...>
      if (!normFp.startsWith(normInternalRootPrefix)) {
        continue;
      }
      if (!fs.existsSync(resolvedFp)) {
        continue;
      }

      // Verifica che nessun altro progetto punti alla stessa cartella o a una sua sottocartella/cartella padre
      const isShared = otherProjectPaths.some(
        (otherNorm) =>
          otherNorm === normFp ||
          otherNorm.startsWith(normFp + path.sep) ||
          normFp.startsWith(otherNorm + path.sep)
      );
      if (!isShared && !seen.has(normFp)) {
        seen.add(normFp);
        result.push(resolvedFp);
      }
    }

    return result;
  }

  /**
   * Crea uno snapshot di backup in `~/.gemini/antigravity/backups/` prima dell'eliminazione
   * di un progetto vuoto, salvando il file JSON di configurazione (`~/.gemini/config/projects/<uuid>.json`),
   * eventuali cartelle interne dedicate sotto `~/.gemini/antigravity/projects/` e il `manifest.json`.
   */
  public async backupProject(
    project: ProjectInfo,
    internalDirs: string[],
    operationLabel = 'delete_project'
  ): Promise<string> {
    const ts = this.formatBackupTimestamp();
    const rawPrefix = project.id.replace(/[^0-9a-fA-F]/g, '');
    const shortId = (rawPrefix + '00000000').slice(0, 8).toLowerCase();
    const backupFolder = path.join(
      this.getBackupsDir(),
      `${ts}_${operationLabel}_${shortId}`
    );

    await fs.promises.mkdir(backupFolder, { recursive: true });
    const backedUpItems: string[] = [];

    if (project.configFilePath && fs.existsSync(project.configFilePath)) {
      const dstJson = path.join(
        backupFolder,
        `project_${path.basename(project.configFilePath)}`
      );
      await fs.promises.copyFile(project.configFilePath, dstJson);
      backedUpItems.push('project_config');
    }

    for (const dir of internalDirs) {
      if (fs.existsSync(dir)) {
        const dstInternal = path.join(
          backupFolder,
          'internal_project_dir',
          path.basename(dir)
        );
        await fs.promises.cp(dir, dstInternal, { recursive: true });
        if (!backedUpItems.includes('internal_project_dir')) {
          backedUpItems.push('internal_project_dir');
        }
      }
    }

    const pbPath = path.join(this.getAppDataPath(), 'agyhub_summaries_proto.pb');
    if (fs.existsSync(pbPath)) {
      try {
        await fs.promises.copyFile(
          pbPath,
          path.join(backupFolder, 'agyhub_summaries_proto.pb.bak')
        );
      } catch {
        // Ignora errori opzionali sulla copia .bak del file .pb
      }
    }

    const manifest = {
      schema_version: 1,
      created_at: new Date().toISOString(),
      operation: operationLabel,
      title: `Project: ${project.name}`,
      project_id: project.id,
      project_name: project.name,
      folder_uris: project.folderUris,
      backed_up_items: backedUpItems,
    };
    await fs.promises.writeFile(
      path.join(backupFolder, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf-8'
    );

    this.invalidateCache();
    return backupFolder;
  }

  /**
   * Elimina un progetto VUOTO (privo di conversazioni e subagenti) e ripulisce tutti i metadati associati:
   * 1. Verifica su dati freschi da disco che il progetto non abbia conversazioni o subagenti.
   * 2. Crea opzionalmente uno snapshot di backup in `~/.gemini/antigravity/backups/`.
   * 3. Per progetti `custom`: rimuove il percorso da `antigravityManager.additionalProjectPaths`.
   * 4. Per progetti nativi (`antigravity-config`):
   *    - Rimuove il file JSON in `~/.gemini/config/projects/<uuid>.json`.
   *    - Rimuove eventuali sottocartelle interne dedicate sotto `~/.gemini/antigravity/projects/`
   *      (senza MAI toccare cartelle di lavoro/repository esterne dell'utente).
   *    - Ripulisce eventuali riferimenti residui/orfani al `project_id` in:
   *      - `~/.gemini/antigravity/antigravity_manager_overrides.json`
   *      - `~/.gemini/antigravity/conversation_summaries.db` (`conversation_summaries` e `conversations_fts`)
   *      - `~/.gemini/antigravity/agyhub_summaries_proto.pb`.
   */
  public async deleteEmptyProject(
    projectId: string,
    createBackup: boolean
  ): Promise<{ removedItems: string[]; backupPath?: string }> {
    if (!projectId || projectId === 'outside-of-project') {
      throw new Error('Impossibile eliminare il contenitore Outside of Project.');
    }

    this.invalidateCache();
    const [projects, allConvsWithSubagents] = await Promise.all([
      this.getProjects(),
      this.getConversations(true),
    ]);

    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      throw new Error(`Progetto "${projectId}" non trovato.`);
    }

    const associatedConvs = allConvsWithSubagents.filter(
      (c) => c.projectId === project.id
    );
    if (associatedConvs.length > 0 || project.conversations.length > 0) {
      const count = Math.max(
        associatedConvs.length,
        project.conversations.length
      );
      throw new Error(
        `Il progetto "${project.name}" non è vuoto (${count} conversazioni/subagenti presenti). Sposta o elimina prima le conversazioni.`
      );
    }

    const internalDirsToRemove = this.getInternalProjectFoldersToRemove(
      project,
      projects
    );

    let backupPath: string | undefined;
    if (createBackup) {
      backupPath = await this.backupProject(
        project,
        internalDirsToRemove,
        'delete_project'
      );
    }

    const removedItems: string[] = [];

    // Caso 1: Progetto aggiunto manualmente nelle impostazioni VS Code (`additionalProjectPaths`)
    if (project.source === 'custom') {
      const config = vscode.workspace.getConfiguration('antigravityManager');
      const targetNorm = this.normalizeFsKey(project.folderPath);
      const currentGlobal = config.get<string[]>('additionalProjectPaths', []);
      const filtered = currentGlobal.filter(
        (p) => this.normalizeFsKey(p) !== targetNorm
      );
      await config.update(
        'additionalProjectPaths',
        filtered,
        vscode.ConfigurationTarget.Global
      );
      removedItems.push('additionalProjectPaths setting');
    }

    // Caso 2: Progetto nativo Antigravity (`~/.gemini/config/projects/<uuid>.json`)
    if (project.source === 'antigravity-config') {
      let configFilePath = project.configFilePath;
      if (!configFilePath || !fs.existsSync(configFilePath)) {
        const candidate = path.join(
          this.getProjectsConfigDir(),
          `${project.id}.json`
        );
        if (fs.existsSync(candidate)) {
          configFilePath = candidate;
        }
      }

      if (configFilePath && fs.existsSync(configFilePath)) {
        const projectsDirResolved = path.resolve(this.getProjectsConfigDir());
        const targetJsonResolved = path.resolve(configFilePath);
        if (
          this.normalizeFsKey(targetJsonResolved).startsWith(
            this.normalizeFsKey(projectsDirResolved) + path.sep
          ) &&
          path.basename(targetJsonResolved).toLowerCase() !==
            'outside-of-project.json'
        ) {
          await fs.promises.unlink(targetJsonResolved);
          removedItems.push(`projects/${path.basename(targetJsonResolved)}`);
        }
      }

      // Rimozione sicura delle sole eventuali directory interne in ~/.gemini/antigravity/projects/
      const internalRootResolved = path.resolve(this.getInternalProjectsDir());
      const normInternalRoot = this.normalizeFsKey(internalRootResolved);

      for (const dir of internalDirsToRemove) {
        if (fs.existsSync(dir)) {
          await fs.promises.rm(dir, { recursive: true, force: true });
          removedItems.push(
            `antigravity/projects/${path.relative(internalRootResolved, dir).replace(/\\/g, '/')}`
          );

          // Se la rimozione lascia una sottocartella intermedia vuota (es. projects/git/), la ripulisce fino a internalRoot
          let parentDir = path.dirname(dir);
          while (
            this.normalizeFsKey(parentDir).startsWith(
              normInternalRoot + path.sep
            )
          ) {
            try {
              const remaining = await fs.promises.readdir(parentDir);
              if (remaining.length === 0) {
                await fs.promises.rmdir(parentDir);
                parentDir = path.dirname(parentDir);
              } else {
                break;
              }
            } catch {
              break;
            }
          }
        }
      }
    }

    // Pulizia eventuali mappature residue in antigravity_manager_overrides.json
    const overrides = await this.readProjectOverrides();
    let removedOverrides = 0;
    const pidLower = project.id.toLowerCase();
    for (const [cidKey, mappedPid] of Object.entries(overrides)) {
      if (typeof mappedPid === 'string' && mappedPid.toLowerCase() === pidLower) {
        delete overrides[cidKey];
        removedOverrides++;
      }
    }
    if (removedOverrides > 0) {
      await fs.promises.writeFile(
        this.getProjectOverridesPath(),
        JSON.stringify(overrides, null, 2),
        'utf-8'
      );
      removedItems.push(`overrides (${removedOverrides})`);
    }

    // Pulizia eventuali record orfani in conversation_summaries.db e agyhub_summaries_proto.pb
    if (project.source === 'antigravity-config') {
      const liveCids = allConvsWithSubagents.map((c) => c.id.toLowerCase());
      const sumDbPath = path.join(
        this.getAppDataPath(),
        'conversation_summaries.db'
      );
      const pbPath = path.join(
        this.getAppDataPath(),
        'agyhub_summaries_proto.pb'
      );

      const pyCleanProjectScript = `
import sqlite3, sys, os, json, re

deleted_pid = sys.argv[1]
deleted_pid_lower = deleted_pid.lower()
deleted_pid_bytes_lower = deleted_pid_lower.encode("ascii")
live_cids = set(c.lower() for c in json.loads(sys.argv[2]))
overrides = {k.lower(): v for k, v in json.loads(sys.argv[3]).items()}
sum_db_path = sys.argv[4]
pb_path = sys.argv[5]

cleaned_stores = []

def read_varint(buf, pos):
    res = 0
    shift = 0
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        res |= (b & 0x7f) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7
    raise ValueError("Truncated varint")

def encode_varint(val):
    out = bytearray()
    while val > 0x7f:
        out.append((val & 0x7f) | 0x80)
        val >>= 7
    out.append(val & 0x7f)
    return bytes(out)

def parse_proto_fields(buf):
    pos = 0
    fields = []
    n = len(buf)
    while pos < n:
        tag, pos = read_varint(buf, pos)
        if tag == 0:
            raise ValueError("Invalid tag 0")
        wt = tag & 7
        fn = tag >> 3
        if wt == 0:
            val, pos = read_varint(buf, pos)
            fields.append((fn, wt, val))
        elif wt == 1:
            if pos + 8 > n:
                raise ValueError("Truncated wt 1")
            fields.append((fn, wt, buf[pos:pos+8]))
            pos += 8
        elif wt == 2:
            ln, pos = read_varint(buf, pos)
            if pos + ln > n:
                raise ValueError("Truncated wt 2")
            fields.append((fn, wt, buf[pos:pos+ln]))
            pos += ln
        elif wt == 5:
            if pos + 4 > n:
                raise ValueError("Truncated wt 5")
            fields.append((fn, wt, buf[pos:pos+4]))
            pos += 4
        else:
            raise ValueError(f"Unsupported wire type {wt}")
    return fields

def serialize_proto_fields(fields):
    out = bytearray()
    for fn, wt, val in fields:
        out.extend(encode_varint((fn << 3) | wt))
        if wt == 0:
            out.extend(encode_varint(val))
        elif wt in (1, 5):
            out.extend(val)
        elif wt == 2:
            out.extend(encode_varint(len(val)))
            out.extend(val)
    return bytes(out)

def is_workspace_submsg(b):
    try:
        f = parse_proto_fields(b)
        if len(f) >= 2 and f[0][0] == 1 and f[0][1] == 2 and f[1][0] == 2 and f[1][1] == 2:
            if f[0][2].startswith(b"file:///") and f[1][2].startswith(b"file:///"):
                return True
    except Exception:
        pass
    return False

def replace_pid_in_proto_blob(blob, old_pid_b_lower, new_pid_b):
    try:
        fields = parse_proto_fields(blob)
    except Exception:
        return blob
    new_fields = []
    drop_ws = (new_pid_b == b"outside-of-project")
    for fn, wt, val in fields:
        if wt == 2:
            val_l = val.lower()
            if val_l == old_pid_b_lower:
                new_fields.append((fn, wt, new_pid_b))
            elif drop_ws and (is_workspace_submsg(val) or (val.startswith(b"file:///") and all(32 <= c <= 126 for c in val))):
                pass
            elif old_pid_b_lower in val_l:
                new_fields.append((fn, wt, replace_pid_in_proto_blob(val, old_pid_b_lower, new_pid_b)))
            else:
                new_fields.append((fn, wt, val))
        else:
            new_fields.append((fn, wt, val))
    return serialize_proto_fields(new_fields)

# 1. Pulizia conversation_summaries.db
if os.path.exists(sum_db_path):
    try:
        conn = sqlite3.connect(sum_db_path)
        rows = conn.execute("SELECT conversation_id, project_id, raw_summary FROM conversation_summaries").fetchall()
        db_changes = 0
        for r_cid, r_pid, r_raw in rows:
            cid_l = (r_cid or "").lower()
            pid_match = (r_pid or "").lower() == deleted_pid_lower
            raw_bytes = bytes(r_raw) if r_raw is not None else b""
            raw_match = bool(raw_bytes and deleted_pid_bytes_lower in raw_bytes.lower())
            if pid_match or raw_match:
                if cid_l in live_cids:
                    fb_pid = overrides.get(cid_l, "outside-of-project")
                    if fb_pid.lower() == deleted_pid_lower:
                        fb_pid = "outside-of-project"
                    new_raw = replace_pid_in_proto_blob(raw_bytes, deleted_pid_bytes_lower, fb_pid.encode("ascii")) if r_raw is not None else None
                    if fb_pid == "outside-of-project":
                        conn.execute(
                            "UPDATE conversation_summaries SET project_id = ?, workspace_uris = '[]', raw_summary = ? WHERE conversation_id = ?",
                            (fb_pid, new_raw, r_cid)
                        )
                    else:
                        conn.execute(
                            "UPDATE conversation_summaries SET project_id = ?, raw_summary = ? WHERE conversation_id = ?",
                            (fb_pid, new_raw, r_cid)
                        )
                    try:
                        conn.execute(
                            "UPDATE conversations_fts SET project = ? WHERE lower(conversation_id) = ?",
                            (fb_pid, cid_l)
                        )
                    except Exception:
                        pass
                else:
                    conn.execute("DELETE FROM conversation_summaries WHERE conversation_id = ?", (r_cid,))
                    try:
                        conn.execute("DELETE FROM conversations_fts WHERE lower(conversation_id) = ?", (cid_l,))
                    except Exception:
                        pass
                db_changes += 1

        try:
            fts_rows = conn.execute("SELECT conversation_id FROM conversations_fts WHERE lower(project) = ?", (deleted_pid_lower,)).fetchall()
            for (fts_cid,) in fts_rows:
                fc_l = (fts_cid or "").lower()
                if fc_l in live_cids:
                    fb_pid = overrides.get(fc_l, "outside-of-project")
                    if fb_pid.lower() == deleted_pid_lower:
                        fb_pid = "outside-of-project"
                    conn.execute("UPDATE conversations_fts SET project = ?, workspace = '' WHERE conversation_id = ?", (fb_pid, fts_cid))
                else:
                    conn.execute("DELETE FROM conversations_fts WHERE conversation_id = ?", (fts_cid,))
                db_changes += 1
        except Exception:
            pass

        if db_changes > 0:
            conn.commit()
            cleaned_stores.append(f"conversation_summaries.db ({db_changes})")
        conn.close()
    except Exception:
        pass

# 2. Pulizia agyhub_summaries_proto.pb
uuid_re = re.compile(rb"\\$([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})")
if os.path.exists(pb_path):
    try:
        with open(pb_path, "rb") as f:
            pb_bytes = f.read()
        top_fields = parse_proto_fields(pb_bytes)
        new_top = []
        pb_changes = 0
        for fn, wt, val in top_fields:
            if wt == 2 and deleted_pid_bytes_lower in val.lower():
                found_uuids = [m.decode("ascii").lower() for m in uuid_re.findall(val)]
                conv_uuids = [u for u in found_uuids if u != deleted_pid_lower]
                live_match = next((u for u in conv_uuids if u in live_cids), None)
                if live_match:
                    fb_pid = overrides.get(live_match, "outside-of-project")
                    if fb_pid.lower() == deleted_pid_lower:
                        fb_pid = "outside-of-project"
                    new_val = replace_pid_in_proto_blob(val, deleted_pid_bytes_lower, fb_pid.encode("ascii"))
                    new_top.append((fn, wt, new_val))
                pb_changes += 1
            else:
                new_top.append((fn, wt, val))
        if pb_changes > 0:
            with open(pb_path, "wb") as f:
                f.write(serialize_proto_fields(new_top))
            cleaned_stores.append(f"agyhub_summaries_proto.pb ({pb_changes})")
    except Exception:
        pass

print(json.dumps(cleaned_stores))
`.trim();

      try {
        const { stdout } = await execFileAsync('python', [
          '-c',
          pyCleanProjectScript,
          project.id,
          JSON.stringify(liveCids),
          JSON.stringify(overrides),
          sumDbPath,
          pbPath,
        ]);
        const cleanedStores = JSON.parse(stdout.trim()) as string[];
        for (const s of cleanedStores) {
          removedItems.push(s);
        }
      } catch {
        // Ignora se Python non è disponibile nel PATH: il file JSON del progetto è già stato rimosso
      }
    }

    this.invalidateCache();
    return { removedItems, backupPath };
  }
}
