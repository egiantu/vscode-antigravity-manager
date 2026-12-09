import * as vscode from 'vscode';
import { AntigravityDataService } from '../services/antigravityDataService';
import {
  ArtifactInfo,
  BackupInfo,
  ConversationSummary,
  CustomizationFileInfo,
  ProjectInfo,
} from '../types';
import { ANTIGRAVITY_CONV_URI_SCHEME } from './projectsTreeProvider';

/**
 * Identificativo sintetico per la cartella delle regole e skill globali (`~/.gemini/`)
 * mostrata sotto `.agents Customizations`.
 */
const GLOBAL_CUSTOMIZATIONS_GROUP_ID = '__global_customizations__';

/**
 * Identificativi delle cinque categorie radice mostrate nel pannello inverso `Artifacts & Resources`.
 */
export type ResourceCategoryId =
  | 'artifacts'
  | 'scratch'
  | 'subagents'
  | 'customizations'
  | 'backups';

/**
 * Elemento file (Artifact o Scratch) arricchito con la conversazione generatrice
 * e l'eventuale `ProjectInfo` proprietario.
 */
export interface EnrichedBrainFile {
  file: ArtifactInfo;
  conversation: ConversationSummary;
  project?: ProjectInfo;
}

/**
 * Unione discriminata (`kind`) di tutti i nodi visualizzabili nel secondo pannello
 * ad albero inverso (`antigravityResources` — "Artifacts & Resources").
 */
export type ResourceTreeNode =
  | {
      /** Nodo radice di categoria (`Artifacts`, `Scratch Files`, `Subagents`, `.agents Customizations`, `Backups`). */
      kind: 'category';
      category: ResourceCategoryId;
      label: string;
      count: number;
      totalTokens?: number;
      defaultExpanded: boolean;
    }
  | {
      /** Nodo intermedio di raggruppamento per Progetto (attivo quando `groupByProject === true`). */
      kind: 'categoryProjectGroup';
      category: ResourceCategoryId;
      projectId: string;
      projectName: string;
      project?: ProjectInfo;
      count: number;
      latestTimestamp: number;
    }
  | {
      /** Singolo Artifact o Scratch File con indicazione di Progetto e Conversazione. */
      kind: 'brainFile';
      entry: EnrichedBrainFile;
      hideProjectInDescription: boolean;
    }
  | {
      /** Singola conversazione Subagent (espandibile per vedere Viewer, Artifacts, Scratch e sotto-agenti). */
      kind: 'conversation';
      conversation: ConversationSummary;
      project?: ProjectInfo;
      hideProjectInDescription?: boolean;
    }
  | {
      /** Nodo azione per aprire il Conversation Viewer di una conversazione/subagent. */
      kind: 'transcript';
      conversation: ConversationSummary;
    }
  | {
      /** Sotto-cartella Artifacts dentro un Subagent espanso. */
      kind: 'artifactsGroup';
      conversation: ConversationSummary;
      project?: ProjectInfo;
    }
  | {
      /** Sotto-cartella Scratch Files dentro un Subagent espanso. */
      kind: 'scratchGroup';
      conversation: ConversationSummary;
      project?: ProjectInfo;
    }
  | {
      /** Sotto-cartella Subagents annidati dentro un Subagent espanso. */
      kind: 'subagentsGroup';
      conversation: ConversationSummary;
      project?: ProjectInfo;
    }
  | {
      /** Singolo file di customizzazione `.agents/` (rules, skills, ecc.). */
      kind: 'customizationFile';
      info: CustomizationFileInfo;
      hideProjectInDescription: boolean;
    }
  | {
      /** Singola cartella di Backup in `~/.gemini/antigravity/backups/` (espandibile per leggere i file salvati). */
      kind: 'backup';
      backup: BackupInfo;
      project?: ProjectInfo;
      hideProjectInDescription: boolean;
    }
  | {
      /** Singolo file ispezionabile all'interno di uno snapshot di Backup (`manifest.json`, `.pbtxt`, `brain/...`). */
      kind: 'backupInspectableFile';
      label: string;
      filePath: string;
      updatedAt: Date;
    };

/**
 * Provider della seconda TreeView `antigravityResources` ("Artifacts & Resources").
 *
 * Presenta una vista inversa trasversale a tutti i progetti:
 * - `Artifacts` (tutti i documenti generati in `brain/<cid>/`)
 * - `Scratch Files` (tutti i file temporanei in `brain/<cid>/scratch/`)
 * - `Subagents` (tutte le esecuzioni di subagenti in tutti i progetti)
 * - `.agents Customizations` (tutte le regole e skill `.agents/` dei progetti)
 * - `Backups` (tutti gli snapshot salvati in `~/.gemini/antigravity/backups/`)
 *
 * Supporta due modalità commutabili direttamente dalla barra del titolo del pannello:
 * 1. **Lista ordinata per data (default)**: mostra tutti gli elementi dal più recente con `📁 Progetto` e `💬 Chat` a fianco.
 * 2. **Raggruppata per Progetto**: raggruppa gli elementi di ogni categoria sotto i rispettivi Progetti.
 */
export class ResourcesTreeProvider
  implements vscode.TreeDataProvider<ResourceTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ResourceTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private groupByProject = false;

  constructor(
    private readonly dataService: AntigravityDataService,
    initialGroupByProject = false
  ) {
    this.groupByProject = initialGroupByProject;
  }

  /**
   * Restituisce `true` se gli elementi dentro ciascuna categoria sono raggruppati per Progetto.
   */
  public isGroupedByProject(): boolean {
    return this.groupByProject;
  }

  /**
   * Imposta la modalità di raggruppamento per Progetto (`true`) o lista piatta per data (`false`)
   * e ridisegna la TreeView.
   */
  public setGroupByProject(grouped: boolean): void {
    this.groupByProject = grouped;
    this.refresh();
  }

  /**
   * Forza il ricalcolo e il ridisegno completo della TreeView inversa.
   */
  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  /**
   * Abbrevia un titolo lungo per mantenerlo leggibile nella descrizione laterale della sidebar.
   */
  private truncateText(text: string, maxLen = 34): string {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) {
      return clean;
    }
    return `${clean.slice(0, maxLen - 1)}…`;
  }

  /**
   * Converte un nodo `ResourceTreeNode` in un `vscode.TreeItem`.
   */
  public getTreeItem(element: ResourceTreeNode): vscode.TreeItem {
    const yellowBadgeEnabled = vscode.workspace
      .getConfiguration('antigravityManager')
      .get<boolean>('yellowConversationBadge', false);

    switch (element.kind) {
      case 'category': {
        const collapsible =
          element.count === 0
            ? vscode.TreeItemCollapsibleState.None
            : element.defaultExpanded
              ? vscode.TreeItemCollapsibleState.Expanded
              : vscode.TreeItemCollapsibleState.Collapsed;

        // Usiamo un id dipendente dalla modalità di raggruppamento così VS Code aggiorna pulitamente i nodi figli
        const item = new vscode.TreeItem(element.label, collapsible);
        item.id = `cat:${element.category}:${this.groupByProject ? 'grouped' : 'flat'}`;
        item.contextValue = `resourceCategory_${element.category}`;

        const tokenSuffix =
          element.totalTokens && element.totalTokens > 0
            ? ` · 🪙 ${this.dataService.formatCompactTokenCount(element.totalTokens)}`
            : '';
        item.description = `(${element.count})${tokenSuffix}`;

        switch (element.category) {
          case 'artifacts':
            item.iconPath = new vscode.ThemeIcon(
              'files',
              new vscode.ThemeColor('charts.blue')
            );
            item.tooltip = `Tutti gli Artifacts generati in tutti i progetti (${element.count})`;
            break;
          case 'scratch':
            item.iconPath = new vscode.ThemeIcon(
              'beaker',
              new vscode.ThemeColor('charts.green')
            );
            item.tooltip = `Tutti gli Scratch Files temporanei di tutti i progetti (${element.count})`;
            break;
          case 'subagents':
            item.iconPath = new vscode.ThemeIcon(
              'organization',
              new vscode.ThemeColor('charts.purple')
            );
            item.tooltip = new vscode.MarkdownString(
              `**🤖 Tutti i Subagents (${element.count})**` +
                (element.totalTokens && element.totalTokens > 0
                  ? `\n\n- **Token complessivi:** \`${element.totalTokens.toLocaleString()}\``
                  : '')
            );
            break;
          case 'customizations':
            item.iconPath = new vscode.ThemeIcon(
              'settings-gear',
              new vscode.ThemeColor('charts.yellow')
            );
            item.tooltip = `Tutti i file di customizzazione globali (~/.gemini) e di progetto (${element.count})`;
            break;
          case 'backups':
            item.iconPath = new vscode.ThemeIcon(
              'history',
              new vscode.ThemeColor('charts.orange')
            );
            item.tooltip = `Tutti i backup salvati in ~/.gemini/antigravity/backups/ (${element.count})`;
            break;
        }
        return item;
      }

      case 'categoryProjectGroup': {
        const isGlobalGroup =
          element.projectId === GLOBAL_CUSTOMIZATIONS_GROUP_ID;
        const isStandalone =
          !isGlobalGroup &&
          (!element.project || element.projectId === 'outside-of-project');
        const item = new vscode.TreeItem(
          element.projectName,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.id = `catProj:${element.category}:${element.projectId}`;
        item.contextValue = isGlobalGroup
          ? 'globalCustomizationsGroup'
          : element.project
            ? element.project.isEmpty
              ? 'projectEmpty'
              : element.project.folderPath
                ? 'project'
                : 'standaloneResourceProject'
            : 'standaloneResourceProject';
        item.description = `(${element.count})`;

        if (isGlobalGroup) {
          // Cartella regole e skill globali con colore viola (distinto dal blu usato per le cartelle progetto)
          item.iconPath = new vscode.ThemeIcon(
            'folder-opened',
            new vscode.ThemeColor('charts.purple')
          );
          item.tooltip = new vscode.MarkdownString(
            `**🌐 ${element.projectName}**\n\n` +
              `- **Regole e Skill globali:** \`${element.count}\`\n` +
              `- **Percorso radice:** \`${this.dataService.getGeminiHomeDir()}\``
          );
        } else {
          item.iconPath = new vscode.ThemeIcon(
            isStandalone ? 'comment-multiple' : 'folder-opened',
            new vscode.ThemeColor(isStandalone ? 'charts.green' : 'charts.blue')
          );
          const folderDetails =
            element.project?.folderPaths &&
            element.project.folderPaths.length > 1
              ? `- **Cartelle Progetto (${element.project.folderPaths.length}):**\n` +
                element.project.folderPaths.map((p) => `  - \`${p}\``).join('\n')
              : element.project?.folderPath
                ? `- **Percorso Progetto:** \`${element.project.folderPath}\``
                : `- **Associazione:** Conversazioni fuori progetto (\`outside-of-project\`)`;
          item.tooltip = new vscode.MarkdownString(
            `**📁 ${element.projectName}**\n\n` +
              `- **Elementi in questa categoria:** \`${element.count}\`\n` +
              folderDetails
          );
        }
        return item;
      }

      case 'brainFile': {
        const { file, conversation, project } = element.entry;
        const ageText = this.dataService.formatRelativeAge(file.updatedAt);
        const projectLabel =
          project?.name || conversation.projectName || 'Outside of Project';
        const shortConv = this.truncateText(conversation.title, 30);

        const item = new vscode.TreeItem(
          file.name,
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = project?.folderPath
          ? 'inverseBrainFileWithProject'
          : 'inverseBrainFileStandalone';

        item.description = element.hideProjectInDescription
          ? `🕒 ${ageText} · 💬 ${shortConv}`
          : `📁 ${projectLabel} · 🕒 ${ageText} · 💬 ${shortConv}`;

        item.tooltip = new vscode.MarkdownString(
          `**${file.isScratch ? '🧪 Scratch File' : '📄 Artifact'}: ${file.name}**\n\n` +
            `- **Progetto:** \`${projectLabel}\`${project?.folderPath ? ` (\`${project.folderPath}\`)` : ''}\n` +
            `- **Conversazione:** ${conversation.title}\n` +
            `- **Conversation ID:** \`${conversation.id}\`\n` +
            `- **Ultima modifica:** \`${ageText}\` (${file.updatedAt.toLocaleString()})\n` +
            `- **Percorso file:** \`${file.filePath}\``
        );

        item.resourceUri = vscode.Uri.file(file.filePath);
        item.command = {
          command: 'vscode.open',
          title: 'Open File',
          arguments: [vscode.Uri.file(file.filePath)],
        };
        return item;
      }

      case 'conversation': {
        const conv = element.conversation;
        const projectLabel =
          element.project?.name || conv.projectName || 'Outside of Project';
        const ageText = this.dataService.formatRelativeAge(conv.updatedAt);
        const displayTokens = conv.isSubagent
          ? conv.tokenUsage.totalTokens
          : conv.totalTokensWithSubagents;
        const tokenPart =
          displayTokens > 0
            ? ` · 🪙 ${this.dataService.formatCompactTokenCount(displayTokens)}`
            : '';
        const parentPart = conv.parentTitle
          ? ` · ↳ ${this.truncateText(conv.parentTitle, 26)}`
          : '';

        const item = new vscode.TreeItem(
          conv.title,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = element.project?.folderPath
          ? 'conversationWithProject'
          : 'conversation';

        item.description = element.hideProjectInDescription
          ? `🕒 ${ageText}${tokenPart}${parentPart}`
          : `📁 ${projectLabel} · 🕒 ${ageText}${tokenPart}${parentPart}`;

        const tokenLines: string[] = [];
        if (
          conv.tokenUsage.totalTokens > 0 ||
          conv.totalTokensWithSubagents > 0
        ) {
          tokenLines.push(
            `- **Token:** \`${conv.tokenUsage.totalTokens.toLocaleString()}\` (in: \`${conv.tokenUsage.inputTokens.toLocaleString()}\`, cache: \`${conv.tokenUsage.cacheReadTokens.toLocaleString()}\`, out: \`${conv.tokenUsage.outputTokens.toLocaleString()}\`)`
          );
        }

        item.tooltip = new vscode.MarkdownString(
          `**🤖 ${conv.title}**\n\n` +
            `- **Progetto:** \`${projectLabel}\`${element.project?.folderPath ? ` (\`${element.project.folderPath}\`)` : ''}\n` +
            (conv.parentTitle
              ? `- **Conversazione Padre:** ${conv.parentTitle} (\`${conv.parentId}\`)\n`
              : '') +
            `- **Ultimo aggiornamento:** \`${ageText}\` (${conv.updatedAt.toLocaleString()})\n` +
            `- **Subagent ID:** \`${conv.id}\`\n` +
            `- **Steps:** ${conv.stepCount} | **Artifacts:** ${conv.artifacts.length} | **Scratch:** ${conv.scratchFiles.length}` +
            (tokenLines.length > 0 ? `\n${tokenLines.join('\n')}` : '')
        );

        item.iconPath = new vscode.ThemeIcon(
          conv.isSubagent ? 'hubot' : 'comment-discussion',
          new vscode.ThemeColor(
            conv.isSubagent ? 'charts.purple' : 'charts.yellow'
          )
        );

        if (yellowBadgeEnabled) {
          const compactBadge = this.dataService.formatCompactBadgeAge(
            conv.updatedAt
          );
          item.resourceUri = vscode.Uri.from({
            scheme: ANTIGRAVITY_CONV_URI_SCHEME,
            path: `/${conv.id}`,
            query: `badge=${encodeURIComponent(compactBadge)}&age=${encodeURIComponent(ageText)}`,
          });
        }

        return item;
      }

      case 'transcript': {
        const conv = element.conversation;
        const item = new vscode.TreeItem(
          'Open Conversation Viewer',
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'transcript';
        item.description = `(${conv.stepCount} steps)`;
        item.iconPath = new vscode.ThemeIcon(
          'book',
          new vscode.ThemeColor('charts.orange')
        );
        item.command = {
          command: 'antigravityManager.openConversationWebview',
          title: 'Open Conversation Viewer',
          arguments: [element],
        };
        return item;
      }

      case 'artifactsGroup': {
        const count = element.conversation.artifacts.length;
        const item = new vscode.TreeItem(
          'Artifacts',
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'artifactsGroup';
        item.description = `(${count})`;
        item.iconPath = new vscode.ThemeIcon(
          'files',
          new vscode.ThemeColor('charts.blue')
        );
        return item;
      }

      case 'scratchGroup': {
        const count = element.conversation.scratchFiles.length;
        const item = new vscode.TreeItem(
          'Scratch Files',
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'scratchGroup';
        item.description = `(${count})`;
        item.iconPath = new vscode.ThemeIcon(
          'beaker',
          new vscode.ThemeColor('charts.green')
        );
        return item;
      }

      case 'subagentsGroup': {
        const count = element.conversation.subagents.length;
        const item = new vscode.TreeItem(
          'Subagents',
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'subagentsGroup';
        item.description = `(${count})`;
        item.iconPath = new vscode.ThemeIcon(
          'organization',
          new vscode.ThemeColor('charts.purple')
        );
        return item;
      }

      case 'customizationFile': {
        const { info } = element;
        const ageText = this.dataService.formatRelativeAge(info.updatedAt);
        const displayLabel = info.relativePath
          .replace(/^(?:\.agents|\.agent|_agents|_agent)[\\/]/i, '')
          .replace(/\\/g, '/');

        const item = new vscode.TreeItem(
          displayLabel,
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = info.project?.folderPath
          ? 'inverseCustomizationWithProject'
          : 'inverseCustomizationStandalone';
        const scopeLabel = info.isGlobal
          ? '🌐 Global'
          : `📁 ${info.project?.name || 'Project'}`;
        item.description = element.hideProjectInDescription
          ? `🕒 ${ageText}`
          : `${scopeLabel} · 🕒 ${ageText}`;

        item.tooltip = new vscode.MarkdownString(
          `**⚙️ Customizzazione: ${displayLabel}**\n\n` +
            (info.isGlobal
              ? `- **Ambito:** \`Global (~/.gemini)\`\n`
              : `- **Progetto:** \`${info.project?.name || 'N/A'}\`\n`) +
            `- **Cartella sorgente:** \`${info.sourceFolderPath}\`\n` +
            `- **Ultima modifica:** \`${ageText}\` (${info.updatedAt.toLocaleString()})\n` +
            `- **Percorso file:** \`${info.filePath}\``
        );
        item.resourceUri = vscode.Uri.file(info.filePath);
        item.command = {
          command: 'vscode.open',
          title: 'Open Customization File',
          arguments: [vscode.Uri.file(info.filePath)],
        };
        return item;
      }

      case 'backup': {
        const { backup, project } = element;
        const ageText = this.dataService.formatRelativeAge(backup.createdAt);
        const projectLabel =
          project?.name || backup.projectName || 'Outside of Project';
        const hasFiles = backup.inspectableFiles.length > 0;

        const item = new vscode.TreeItem(
          backup.title,
          hasFiles
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = project?.folderPath
          ? 'inverseBackupWithProject'
          : 'inverseBackupStandalone';
        item.description = element.hideProjectInDescription
          ? `[${backup.operation}] · 🕒 ${ageText}`
          : `📁 ${projectLabel} · [${backup.operation}] · 🕒 ${ageText}`;

        item.tooltip = new vscode.MarkdownString(
          `**🗄️ Backup: ${backup.title}**\n\n` +
            `- **Progetto:** \`${projectLabel}\`${project?.folderPath ? ` (\`${project.folderPath}\`)` : ''}\n` +
            `- **Operazione:** \`${backup.operation}\`\n` +
            (backup.conversationId
              ? `- **Conversation ID:** \`${backup.conversationId}\`\n`
              : '') +
            `- **Creato:** \`${ageText}\` (${backup.createdAt.toLocaleString()})\n` +
            `- **Elementi salvati:** \`${backup.backedUpItems.join(', ') || 'N/A'}\`\n` +
            `- **Cartella Backup:** \`${backup.folderPath}\``
        );
        item.iconPath = new vscode.ThemeIcon(
          'archive',
          new vscode.ThemeColor('charts.orange')
        );
        return item;
      }

      case 'backupInspectableFile': {
        const ageText = this.dataService.formatRelativeAge(element.updatedAt);
        const item = new vscode.TreeItem(
          element.label,
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'backupInspectableFile';
        item.description = ageText;
        item.tooltip = element.filePath;
        item.resourceUri = vscode.Uri.file(element.filePath);
        item.command = {
          command: 'vscode.open',
          title: 'Open Backed Up File',
          arguments: [vscode.Uri.file(element.filePath)],
        };
        return item;
      }
    }
  }

  /**
   * Raccoglie tutti i dati trasversali necessari per popolare le categorie della vista inversa.
   */
  private async collectAllResources(): Promise<{
    projectById: Map<string, ProjectInfo>;
    artifacts: EnrichedBrainFile[];
    scratchFiles: EnrichedBrainFile[];
    subagents: Array<{ conversation: ConversationSummary; project?: ProjectInfo }>;
    customizations: CustomizationFileInfo[];
    backups: Array<{ backup: BackupInfo; project?: ProjectInfo }>;
  }> {
    const [projects, allConversations, customizations, rawBackups] =
      await Promise.all([
        this.dataService.getProjects(),
        this.dataService.getConversations(true),
        this.dataService.getAllCustomizationFiles(),
        this.dataService.getBackups(),
      ]);

    const projectById = new Map<string, ProjectInfo>();
    for (const p of projects) {
      projectById.set(p.id, p);
    }

    const seenArtifacts = new Set<string>();
    const seenScratch = new Set<string>();
    const artifacts: EnrichedBrainFile[] = [];
    const scratchFiles: EnrichedBrainFile[] = [];
    const subagents: Array<{
      conversation: ConversationSummary;
      project?: ProjectInfo;
    }> = [];

    for (const conv of allConversations) {
      const project =
        conv.projectId && conv.projectId !== 'outside-of-project'
          ? projectById.get(conv.projectId)
          : undefined;

      if (conv.isSubagent) {
        subagents.push({ conversation: conv, project });
      }

      for (const art of conv.artifacts) {
        const norm = art.filePath.toLowerCase();
        if (!seenArtifacts.has(norm)) {
          seenArtifacts.add(norm);
          artifacts.push({ file: art, conversation: conv, project });
        }
      }

      for (const scr of conv.scratchFiles) {
        const norm = scr.filePath.toLowerCase();
        if (!seenScratch.has(norm)) {
          seenScratch.add(norm);
          scratchFiles.push({ file: scr, conversation: conv, project });
        }
      }
    }

    artifacts.sort(
      (a, b) => b.file.updatedAt.getTime() - a.file.updatedAt.getTime()
    );
    scratchFiles.sort(
      (a, b) => b.file.updatedAt.getTime() - a.file.updatedAt.getTime()
    );
    subagents.sort(
      (a, b) =>
        b.conversation.updatedAt.getTime() - a.conversation.updatedAt.getTime()
    );

    const backups = rawBackups.map((backup) => ({
      backup,
      project:
        backup.projectId && backup.projectId !== 'outside-of-project'
          ? projectById.get(backup.projectId)
          : undefined,
    }));

    return {
      projectById,
      artifacts,
      scratchFiles,
      subagents,
      customizations,
      backups,
    };
  }

  /**
   * Costruisce i gruppi per Progetto all'interno di una specifica categoria.
   */
  private buildProjectGroupsForCategory(
    category: ResourceCategoryId,
    items: Array<{
      projectId?: string;
      projectName?: string;
      project?: ProjectInfo;
      timestamp: number;
    }>
  ): ResourceTreeNode[] {
    const groupsMap = new Map<
      string,
      {
        projectId: string;
        projectName: string;
        project?: ProjectInfo;
        count: number;
        latestTimestamp: number;
      }
    >();

    for (const it of items) {
      const pid =
        it.project?.id ||
        (it.projectId && it.projectId !== 'outside-of-project'
          ? it.projectId
          : 'outside-of-project');
      const pname =
        it.project?.name ||
        (pid !== 'outside-of-project'
          ? it.projectName || pid
          : 'Outside of Project');

      const existing = groupsMap.get(pid);
      if (!existing) {
        groupsMap.set(pid, {
          projectId: pid,
          projectName: pname,
          project: it.project,
          count: 1,
          latestTimestamp: it.timestamp,
        });
      } else {
        existing.count += 1;
        if (it.timestamp > existing.latestTimestamp) {
          existing.latestTimestamp = it.timestamp;
        }
      }
    }

    const groups = Array.from(groupsMap.values());
    groups.sort((a, b) => {
      // Mantiene "Outside of Project" in fondo rispetto ai progetti reali
      if (
        a.projectId === 'outside-of-project' &&
        b.projectId !== 'outside-of-project'
      ) {
        return 1;
      }
      if (
        b.projectId === 'outside-of-project' &&
        a.projectId !== 'outside-of-project'
      ) {
        return -1;
      }
      return b.latestTimestamp - a.latestTimestamp;
    });

    return groups.map((g) => ({
      kind: 'categoryProjectGroup',
      category,
      projectId: g.projectId,
      projectName: g.projectName,
      project: g.project,
      count: g.count,
      latestTimestamp: g.latestTimestamp,
    }));
  }

  /**
   * Restituisce i nodi figli per ogni elemento dell'albero inverso.
   */
  public async getChildren(
    element?: ResourceTreeNode
  ): Promise<ResourceTreeNode[]> {
    const data = await this.collectAllResources();

    // 1. Radice: le 5 categorie inverse richieste dall'utente
    if (!element) {
      const totalSubagentTokens = data.subagents.reduce(
        (sum, s) => sum + s.conversation.tokenUsage.totalTokens,
        0
      );

      return [
        {
          kind: 'category',
          category: 'artifacts',
          label: 'Artifacts',
          count: data.artifacts.length,
          defaultExpanded: true,
        },
        {
          kind: 'category',
          category: 'scratch',
          label: 'Scratch Files',
          count: data.scratchFiles.length,
          defaultExpanded: false,
        },
        {
          kind: 'category',
          category: 'subagents',
          label: 'Subagents',
          count: data.subagents.length,
          totalTokens: totalSubagentTokens,
          defaultExpanded: false,
        },
        {
          kind: 'category',
          category: 'customizations',
          label: '.agents Customizations',
          count: data.customizations.length,
          defaultExpanded: false,
        },
        {
          kind: 'category',
          category: 'backups',
          label: 'Backups',
          count: data.backups.length,
          defaultExpanded: false,
        },
      ];
    }

    // 2. Espansione di una Categoria radice (piatta per data oppure raggruppata per Progetto)
    if (element.kind === 'category') {
      if (this.groupByProject) {
        switch (element.category) {
          case 'artifacts':
            return this.buildProjectGroupsForCategory(
              'artifacts',
              data.artifacts.map((e) => ({
                projectId: e.conversation.projectId,
                projectName: e.conversation.projectName,
                project: e.project,
                timestamp: e.file.updatedAt.getTime(),
              }))
            );
          case 'scratch':
            return this.buildProjectGroupsForCategory(
              'scratch',
              data.scratchFiles.map((e) => ({
                projectId: e.conversation.projectId,
                projectName: e.conversation.projectName,
                project: e.project,
                timestamp: e.file.updatedAt.getTime(),
              }))
            );
          case 'subagents':
            return this.buildProjectGroupsForCategory(
              'subagents',
              data.subagents.map((s) => ({
                projectId: s.conversation.projectId,
                projectName: s.conversation.projectName,
                project: s.project,
                timestamp: s.conversation.updatedAt.getTime(),
              }))
            );
          case 'customizations': {
            const globalItems = data.customizations.filter((c) => c.isGlobal);
            const projectItems = data.customizations.filter((c) => !c.isGlobal);
            const nodes: ResourceTreeNode[] = [];
            if (globalItems.length > 0) {
              nodes.push({
                kind: 'categoryProjectGroup',
                category: 'customizations',
                projectId: GLOBAL_CUSTOMIZATIONS_GROUP_ID,
                projectName: 'Global (~/.gemini)',
                project: undefined,
                count: globalItems.length,
                latestTimestamp: Math.max(
                  ...globalItems.map((g) => g.updatedAt.getTime())
                ),
              });
            }
            nodes.push(
              ...this.buildProjectGroupsForCategory(
                'customizations',
                projectItems.map((c) => ({
                  projectId: c.project?.id,
                  projectName: c.project?.name,
                  project: c.project,
                  timestamp: c.updatedAt.getTime(),
                }))
              )
            );
            return nodes;
          }
          case 'backups':
            return this.buildProjectGroupsForCategory(
              'backups',
              data.backups.map((b) => ({
                projectId: b.backup.projectId,
                projectName: b.backup.projectName,
                project: b.project,
                timestamp: b.backup.createdAt.getTime(),
              }))
            );
        }
      }

      // Modalità default: lista ordinata per data con Progetto e Conversazione indicati a fianco
      switch (element.category) {
        case 'artifacts':
          return data.artifacts.map((entry) => ({
            kind: 'brainFile',
            entry,
            hideProjectInDescription: false,
          }));
        case 'scratch':
          return data.scratchFiles.map((entry) => ({
            kind: 'brainFile',
            entry,
            hideProjectInDescription: false,
          }));
        case 'subagents':
          return data.subagents.map((s) => ({
            kind: 'conversation',
            conversation: s.conversation,
            project: s.project,
            hideProjectInDescription: false,
          }));
        case 'customizations': {
          const globalItems = data.customizations.filter((c) => c.isGlobal);
          const projectItems = data.customizations.filter((c) => !c.isGlobal);
          const nodes: ResourceTreeNode[] = [];
          if (globalItems.length > 0) {
            nodes.push({
              kind: 'categoryProjectGroup',
              category: 'customizations',
              projectId: GLOBAL_CUSTOMIZATIONS_GROUP_ID,
              projectName: 'Global (~/.gemini)',
              project: undefined,
              count: globalItems.length,
              latestTimestamp: Math.max(
                ...globalItems.map((g) => g.updatedAt.getTime())
              ),
            });
          }
          nodes.push(
            ...projectItems.map((info) => ({
              kind: 'customizationFile' as const,
              info,
              hideProjectInDescription: false,
            }))
          );
          return nodes;
        }
        case 'backups':
          return data.backups.map((b) => ({
            kind: 'backup',
            backup: b.backup,
            project: b.project,
            hideProjectInDescription: false,
          }));
      }
    }

    // 3. Espansione di un gruppo Progetto dentro una Categoria (quando groupByProject === true)
    if (element.kind === 'categoryProjectGroup') {
      const matchesPid = (pid?: string) => {
        const norm =
          pid && pid !== 'outside-of-project' ? pid : 'outside-of-project';
        return norm === element.projectId;
      };

      switch (element.category) {
        case 'artifacts':
          return data.artifacts
            .filter((e) => matchesPid(e.project?.id || e.conversation.projectId))
            .map((entry) => ({
              kind: 'brainFile',
              entry,
              hideProjectInDescription: true,
            }));
        case 'scratch':
          return data.scratchFiles
            .filter((e) => matchesPid(e.project?.id || e.conversation.projectId))
            .map((entry) => ({
              kind: 'brainFile',
              entry,
              hideProjectInDescription: true,
            }));
        case 'subagents':
          return data.subagents
            .filter((s) =>
              matchesPid(s.project?.id || s.conversation.projectId)
            )
            .map((s) => ({
              kind: 'conversation',
              conversation: s.conversation,
              project: s.project,
              hideProjectInDescription: true,
            }));
        case 'customizations':
          if (element.projectId === GLOBAL_CUSTOMIZATIONS_GROUP_ID) {
            return data.customizations
              .filter((c) => c.isGlobal)
              .map((info) => ({
                kind: 'customizationFile',
                info,
                hideProjectInDescription: true,
              }));
          }
          return data.customizations
            .filter((c) => !c.isGlobal && matchesPid(c.project?.id))
            .map((info) => ({
              kind: 'customizationFile',
              info,
              hideProjectInDescription: true,
            }));
        case 'backups':
          return data.backups
            .filter((b) => matchesPid(b.project?.id || b.backup.projectId))
            .map((b) => ({
              kind: 'backup',
              backup: b.backup,
              project: b.project,
              hideProjectInDescription: true,
            }));
      }
    }

    // 4. Espansione di un Subagent (identica all'espansione conversazione nel pannello principale)
    if (element.kind === 'conversation') {
      const children: ResourceTreeNode[] = [
        { kind: 'transcript', conversation: element.conversation },
      ];
      if (element.conversation.artifacts.length > 0) {
        children.push({
          kind: 'artifactsGroup',
          conversation: element.conversation,
          project: element.project,
        });
      }
      if (element.conversation.scratchFiles.length > 0) {
        children.push({
          kind: 'scratchGroup',
          conversation: element.conversation,
          project: element.project,
        });
      }
      if (element.conversation.subagents.length > 0) {
        children.push({
          kind: 'subagentsGroup',
          conversation: element.conversation,
          project: element.project,
        });
      }
      return children;
    }

    if (element.kind === 'artifactsGroup') {
      return element.conversation.artifacts.map((file) => ({
        kind: 'brainFile',
        entry: {
          file,
          conversation: element.conversation,
          project: element.project,
        },
        hideProjectInDescription: true,
      }));
    }

    if (element.kind === 'scratchGroup') {
      return element.conversation.scratchFiles.map((file) => ({
        kind: 'brainFile',
        entry: {
          file,
          conversation: element.conversation,
          project: element.project,
        },
        hideProjectInDescription: true,
      }));
    }

    if (element.kind === 'subagentsGroup') {
      return element.conversation.subagents.map((sub) => ({
        kind: 'conversation',
        conversation: sub,
        project: element.project,
        hideProjectInDescription: true,
      }));
    }

    // 5. Espansione di un Backup: mostra i file leggibili salvati nello snapshot
    if (element.kind === 'backup') {
      return element.backup.inspectableFiles.map((f) => ({
        kind: 'backupInspectableFile',
        label: f.label,
        filePath: f.filePath,
        updatedAt: f.updatedAt,
      }));
    }

    return [];
  }
}
