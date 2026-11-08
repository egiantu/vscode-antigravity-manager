import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  ArtifactInfo,
  ConversationSummary,
  ProjectInfo,
  TranscriptStep,
} from '../types';

export class AntigravityDataService {
  /**
   * Restituisce il percorso AppData di Antigravity configurato o quello predefinito (~/.gemini/antigravity).
   */
  public getAppDataPath(): string {
    const config = vscode.workspace.getConfiguration('antigravityManager');
    const customPath = config.get<string>('appDataPath', '').trim();
    if (customPath) {
      return customPath;
    }
    return path.join(os.homedir(), '.gemini', 'antigravity');
  }

  public getBrainPath(): string {
    return path.join(this.getAppDataPath(), 'brain');
  }

  public getDefaultScratchProjectsPath(): string {
    return path.join(this.getAppDataPath(), 'scratch');
  }

  /**
   * Estrae il testo pulito da <USER_REQUEST>...</USER_REQUEST> se presente.
   */
  public extractUserRequestText(rawContent?: string): string {
    if (!rawContent) {
      return '';
    }
    const match = rawContent.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
    if (match && match[1]) {
      return match[1].trim();
    }
    return rawContent.trim();
  }

  /**
   * Elenca tutte le conversazioni presenti in <appDataDir>/brain/<conversation-id>.
   */
  public async getConversations(): Promise<ConversationSummary[]> {
    const brainPath = this.getBrainPath();
    if (!fs.existsSync(brainPath)) {
      return [];
    }

    const entries = await fs.promises.readdir(brainPath, { withFileTypes: true });
    const conversations: ConversationSummary[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) {
        continue;
      }

      const convFolder = path.join(brainPath, entry.name);
      const logsDir = path.join(convFolder, '.system_generated', 'logs');
      const transcriptPath = path.join(logsDir, 'transcript.jsonl');
      const fullTranscriptPath = path.join(logsDir, 'transcript_full.jsonl');

      const folderStat = await fs.promises.stat(convFolder);
      let createdAt = folderStat.birthtime || folderStat.mtime;
      let updatedAt = folderStat.mtime;
      let title = `Conversation ${entry.name.slice(0, 8)}`;
      let stepCount = 0;

      if (fs.existsSync(transcriptPath)) {
        try {
          const stat = await fs.promises.stat(transcriptPath);
          updatedAt = stat.mtime;
          const content = await fs.promises.readFile(transcriptPath, 'utf-8');
          const lines = content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => l.length > 0);
          stepCount = lines.length;

          for (const line of lines) {
            try {
              const step = JSON.parse(line) as TranscriptStep;
              if (step.step_index === 0 && step.created_at) {
                const parsedDate = new Date(step.created_at);
                if (!isNaN(parsedDate.getTime())) {
                  createdAt = parsedDate;
                }
              }
              if (step.type === 'USER_INPUT' && step.content) {
                const cleanPrompt = this.extractUserRequestText(step.content);
                if (cleanPrompt) {
                  const firstLine = cleanPrompt.split(/\r?\n/)[0].trim();
                  title =
                    firstLine.length > 70
                      ? `${firstLine.slice(0, 67)}...`
                      : firstLine;
                  break;
                }
              }
            } catch {
              // Ignora righe JSON parziali o malformate
            }
          }
        } catch {
          // Ignora errori di lettura del transcript
        }
      }

      const artifacts = await this.readArtifactsInDir(convFolder, false);
      const scratchDir = path.join(convFolder, 'scratch');
      const scratchFiles = await this.readArtifactsInDir(scratchDir, true);

      conversations.push({
        id: entry.name,
        title,
        folderPath: convFolder,
        transcriptPath,
        fullTranscriptPath,
        createdAt,
        updatedAt,
        stepCount,
        artifacts,
        scratchFiles,
      });
    }

    conversations.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return conversations;
  }

  /**
   * Legge i file artefatto o scratch all'interno di una cartella conversazione.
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
      const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || entry.name.startsWith('.')) {
          continue;
        }
        // Escludi i file .metadata.json generati accanto agli artefatti
        if (entry.name.endsWith('.metadata.json') || entry.name.endsWith('.resolved')) {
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
      // Ignora errori permessi/lettura
    }

    result.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return result;
  }

  /**
   * Legge gli step di una conversazione da transcript.jsonl, risolvendo opzionalmente
   * le righe con truncated_fields tramite transcript_full.jsonl.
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
    const compactLines = rawCompact
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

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
          if (!fullLines) {
            const rawFull = await fs.promises.readFile(
              conversation.fullTranscriptPath,
              'utf-8'
            );
            fullLines = rawFull
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l.length > 0);
          }
          if (fullLines[i]) {
            step = JSON.parse(fullLines[i]) as TranscriptStep;
          }
        }
        steps.push(step);
      } catch {
        // Ignora righe non valide
      }
    }

    return steps;
  }

  /**
   * Elenca i progetti presenti in <appDataDir>/scratch e nei percorsi aggiuntivi configurati.
   */
  public async getProjects(): Promise<ProjectInfo[]> {
    const projects: ProjectInfo[] = [];
    const seenPaths = new Set<string>();

    // 1. Scansiona le sottocartelle di ~/.gemini/antigravity/scratch
    const scratchRoot = this.getDefaultScratchProjectsPath();
    if (fs.existsSync(scratchRoot)) {
      try {
        const entries = await fs.promises.readdir(scratchRoot, {
          withFileTypes: true,
        });
        for (const entry of entries) {
          if (!entry.isDirectory() || entry.name.startsWith('.')) {
            continue;
          }
          const fullPath = path.join(scratchRoot, entry.name);
          const normalized = path.normalize(fullPath).toLowerCase();
          if (!seenPaths.has(normalized)) {
            seenPaths.add(normalized);
            const info = await this.inspectProjectFolder(fullPath, 'scratch');
            if (info) {
              projects.push(info);
            }
          }
        }
      } catch {
        // Ignora errori di lettura su scratch
      }
    }

    // 2. Aggiungi i percorsi configurati dall'utente in antigravityManager.additionalProjectPaths
    const config = vscode.workspace.getConfiguration('antigravityManager');
    const additionalPaths = config.get<string[]>('additionalProjectPaths', []);
    for (const customPath of additionalPaths) {
      if (!customPath || !fs.existsSync(customPath)) {
        continue;
      }
      const normalized = path.normalize(customPath).toLowerCase();
      if (!seenPaths.has(normalized)) {
        seenPaths.add(normalized);
        const info = await this.inspectProjectFolder(customPath, 'custom');
        if (info) {
          projects.push(info);
        }
      }
    }

    projects.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    return projects;
  }

  private async inspectProjectFolder(
    folderPath: string,
    source: 'scratch' | 'custom'
  ): Promise<ProjectInfo | null> {
    try {
      const stat = await fs.promises.stat(folderPath);
      if (!stat.isDirectory()) {
        return null;
      }

      const agentsDir = path.join(folderPath, '.agents');
      const hasAgentsCustomization = fs.existsSync(agentsDir);
      const customizationFiles: string[] = [];

      if (hasAgentsCustomization) {
        await this.collectFilesRecursive(agentsDir, customizationFiles, 2);
      }

      return {
        name: path.basename(folderPath),
        folderPath,
        source,
        hasAgentsCustomization,
        customizationFiles,
        updatedAt: stat.mtime,
      };
    } catch {
      return null;
    }
  }

  private async collectFilesRecursive(
    dirPath: string,
    outFiles: string[],
    maxDepth: number
  ): Promise<void> {
    if (maxDepth < 0 || !fs.existsSync(dirPath)) {
      return;
    }
    try {
      const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isFile()) {
          outFiles.push(fullPath);
        } else if (entry.isDirectory() && !entry.name.startsWith('.')) {
          await this.collectFilesRecursive(fullPath, outFiles, maxDepth - 1);
        }
      }
    } catch {
      // Ignora errori
    }
  }
}

