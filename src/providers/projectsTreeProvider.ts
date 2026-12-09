import * as path from 'path';
import * as vscode from 'vscode';
import { AntigravityDataService } from '../services/antigravityDataService';
import { ArtifactInfo, ConversationSummary, ProjectInfo } from '../types';

/**
 * Schema URI virtuale utilizzato da `AntigravityDecorationProvider` per associare
 * opzionalmente una `vscode.FileDecoration` (badge e colore giallo) ai nodi conversazione.
 */
export const ANTIGRAVITY_CONV_URI_SCHEME = 'antigravity-conv';

/**
 * Unione discriminata (`kind`) che rappresenta tutti i possibili nodi dell'albero
 * nella TreeView principale `antigravityProjects` ("Projects & Conversations").
 */
export type ProjectTreeNode =
  | {
      /** Nodo radice che rappresenta un Progetto Antigravity (es. `backend-service`, `legacy-core`). */
      kind: 'project';
      project: ProjectInfo;
    }
  | {
      /**
       * Nodo radice che raggruppa le conversazioni non associate ad alcun progetto
       * (`outside-of-project`), suddivise in:
       * - `Conversations` (con titolo esplicito in `annotations/<cid>.pbtxt`, espanse)
       * - `Untitled Conversations` (senza titolo in `.pbtxt`, compresse in fondo)
       */
      kind: 'standaloneGroup';
      title: string;
      conversations: ConversationSummary[];
      expanded: boolean;
    }
  | {
      /** Nodo che rappresenta una singola conversazione (o un subagent). */
      kind: 'conversation';
      conversation: ConversationSummary;
    }
  | {
      /** Nodo azione per aprire la conversazione nel pannello interattivo Webview. */
      kind: 'transcript';
      conversation: ConversationSummary;
    }
  | {
      /** Cartella virtuale che raccoglie i file artefatto (`.md`, ecc.) in `brain/<cid>/`. */
      kind: 'artifactsGroup';
      conversation: ConversationSummary;
    }
  | {
      /** Cartella virtuale che raccoglie i file temporanei in `brain/<cid>/scratch/`. */
      kind: 'scratchGroup';
      conversation: ConversationSummary;
    }
  | {
      /** Cartella virtuale che raccoglie i subagent invocati durante la conversazione. */
      kind: 'subagentsGroup';
      conversation: ConversationSummary;
    }
  | {
      /** Singolo file (artefatto o scratch) apribile direttamente nell'editor di VS Code. */
      kind: 'file';
      file: ArtifactInfo;
      conversation: ConversationSummary;
    }
  | {
      /** Cartella virtuale che raccoglie le regole/skill in `<project>/.agents/`. */
      kind: 'customizationsGroup';
      project: ProjectInfo;
    }
  | {
      /** Singolo file di customizzazione `.agents/` (es. `SKILL.md`, regole `.md`). */
      kind: 'customizationFile';
      filePath: string;
      project: ProjectInfo;
    };

/**
 * Provider principale della TreeView `antigravityProjects` ("Projects & Conversations").
 *
 * Responsabilità:
 * 1. Mostrare in alto tutti i progetti definiti in `~/.gemini/config/projects/*.json`
 *    con il conteggio delle conversazioni tra parentesi `(N)` e icona colorata.
 * 2. Mostrare sotto ogni progetto le relative conversazioni (ordinate per data di
 *    ultimo aggiornamento decrescente) e le eventuali customizzazioni `.agents/`.
 * 3. Mostrare in basso la sezione `Conversations (N)` per le conversazioni fuori
 *    progetto (`outside-of-project`) e l'archivio compresso `Untitled Conversations (N)`.
 * 4. Consentire l'espansione di ogni conversazione per ispezionare il Transcript Viewer,
 *    gli Artifacts, gli Scratch Files e i Subagents.
 */
export class ProjectsTreeProvider
  implements vscode.TreeDataProvider<ProjectTreeNode>
{
  /** EventEmitter interno che notifica a VS Code quando l'albero deve essere ridisegnato. */
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ProjectTreeNode | undefined | void
  >();

  /** Evento pubblico sottoscritto dal workbench di VS Code per aggiornare la TreeView. */
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly dataService: AntigravityDataService) {}

  /**
   * Forza il ricalcolo e il ridisegno completo della TreeView.
   */
  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  /**
   * Converte un nodo logico `ProjectTreeNode` nella sua rappresentazione grafica `vscode.TreeItem`.
   *
   * Nota tecnica sui colori nelle TreeView native di VS Code (verificata in `@types/vscode`):
   * - `TreeItem.description` (il testo secondario a destra del titolo, es. `(16)` o `2d`)
   *   accetta esclusivamente una `string` semplice e viene renderizzato dal workbench con il
   *   colore di tema fisso `sideBarDescriptionForeground` (grigio attenuato). Non supporta HTML/CSS.
   * - Per applicare tocchi di colore nativi (giallo, blu, viola, verde, arancione) usiamo:
   *   1. `new vscode.ThemeIcon(iconName, new vscode.ThemeColor('charts.*'))` su `item.iconPath`.
   *   2. `AntigravityDecorationProvider` (`vscode.FileDecorationProvider`) associato a `item.resourceUri`
   *      quando l'impostazione `antigravityManager.yellowConversationBadge` è attiva.
   */
  public getTreeItem(element: ProjectTreeNode): vscode.TreeItem {
    const yellowBadgeEnabled = vscode.workspace
      .getConfiguration('antigravityManager')
      .get<boolean>('yellowConversationBadge', false);

    switch (element.kind) {
      case 'project': {
        const { project } = element;
        const hasChildren =
          project.conversations.length > 0 ||
          project.customizationFiles.length > 0;

        const item = new vscode.TreeItem(
          project.name,
          hasChildren
            ? project.conversations.length > 0
              ? vscode.TreeItemCollapsibleState.Expanded
              : vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = project.isEmpty ? 'projectEmpty' : 'project';
        // Mostra il numero di conversazioni del progetto racchiuso tra parentesi: es. "(16)"
        item.description = `(${project.conversations.length})`;
        const foldersTooltipLine =
          project.folderPaths.length > 1
            ? `- **Folders (${project.folderPaths.length}):**\n` +
              project.folderPaths.map((p) => `  - \`${p}\``).join('\n') +
              '\n'
            : `- **Folder:** \`${project.folderPath || 'N/A'}\`\n`;
        const configLine = project.configFilePath
          ? `- **Config File:** \`${project.configFilePath}\`\n`
          : '';
        const emptyNote = project.isEmpty
          ? `\n\n*(Progetto vuoto — puoi eliminarlo con l'icona cestino)*`
          : '';
        item.tooltip = new vscode.MarkdownString(
          `**📁 ${project.name}**\n\n` +
            `- **Project ID:** \`${project.id}\`\n` +
            configLine +
            foldersTooltipLine +
            `- **Conversations:** \`(${project.conversations.length})\`\n` +
            `- **.agents Customizations:** \`${project.customizationFiles.length}\`` +
            emptyNote
        );
        // Icona cartella colorata in azzurro/blu per distinguere visivamente i progetti
        item.iconPath = new vscode.ThemeIcon(
          project.isEmpty ? 'folder' : 'folder-opened',
          new vscode.ThemeColor('charts.blue')
        );
        return item;
      }

      case 'standaloneGroup': {
        const item = new vscode.TreeItem(
          element.title,
          element.expanded
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'standaloneGroup';
        // Mostra il conteggio delle conversazioni tra parentesi: es. "(3)"
        item.description = `(${element.conversations.length})`;
        item.iconPath = new vscode.ThemeIcon(
          element.expanded ? 'comment-multiple' : 'archive',
          new vscode.ThemeColor(
            element.expanded ? 'charts.green' : 'charts.orange'
          )
        );
        return item;
      }

      case 'conversation': {
        const conv = element.conversation;
        const ageText = this.dataService.formatRelativeAge(conv.updatedAt);
        const displayTokens = conv.isSubagent
          ? conv.tokenUsage.totalTokens
          : conv.totalTokensWithSubagents;
        const tokenPart =
          displayTokens > 0
            ? ` · 🪙 ${this.dataService.formatCompactTokenCount(displayTokens)}`
            : '';

        const item = new vscode.TreeItem(
          conv.title,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'conversation';
        // Tempo trascorso dall'ultimo aggiornamento e totale token (es. "🕒 2d · 🪙 14.6k")
        item.description = `🕒 ${ageText}${tokenPart}`;

        const tokenLines: string[] = [];
        if (conv.tokenUsage.totalTokens > 0 || conv.totalTokensWithSubagents > 0) {
          tokenLines.push(
            `- **Token (chat):** \`${conv.tokenUsage.totalTokens.toLocaleString()}\` (in: \`${conv.tokenUsage.inputTokens.toLocaleString()}\`, cache: \`${conv.tokenUsage.cacheReadTokens.toLocaleString()}\`, out: \`${conv.tokenUsage.outputTokens.toLocaleString()}\`)`
          );
          if (!conv.isSubagent && conv.subagents.length > 0) {
            tokenLines.push(
              `- **Token (con subagents):** \`${conv.totalTokensWithSubagents.toLocaleString()}\``
            );
          }
        }

        item.tooltip = new vscode.MarkdownString(
          `**💬 ${conv.title}**\n\n` +
            `- **Ultimo aggiornamento:** \`${ageText}\` (${conv.updatedAt.toLocaleString()})\n` +
            `- **Conversation ID:** \`${conv.id}\`\n` +
            `- **Project:** ${conv.projectName || 'Conversations'}\n` +
            `- **Steps:** ${conv.stepCount}\n` +
            `- **Artifacts:** ${conv.artifacts.length}\n` +
            `- **Subagents:** ${conv.subagents.length}` +
            (tokenLines.length > 0 ? `\n${tokenLines.join('\n')}` : '')
        );

        // Icona gialla (`charts.yellow`) per le conversazioni standard e viola (`charts.purple`) per i subagent
        item.iconPath = new vscode.ThemeIcon(
          conv.isSubagent ? 'hubot' : 'comment-discussion',
          new vscode.ThemeColor(
            conv.isSubagent ? 'charts.purple' : 'charts.yellow'
          )
        );

        // Se l'utente ha abilitato il badge/decorazione gialla tramite FileDecorationProvider,
        // assegniamo un URI virtuale con il badge compatto (max 2 caratteri, es. "2d") nella query.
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
        const subagentsTokens = element.conversation.subagents.reduce(
          (sum, sub) => sum + sub.totalTokensWithSubagents,
          0
        );
        const tokenPart =
          subagentsTokens > 0
            ? ` · 🪙 ${this.dataService.formatCompactTokenCount(subagentsTokens)}`
            : '';
        const item = new vscode.TreeItem(
          'Subagents',
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'subagentsGroup';
        item.description = `(${count})${tokenPart}`;
        if (subagentsTokens > 0) {
          item.tooltip = new vscode.MarkdownString(
            `**🤖 Subagents (${count})**\n\n- **Token totali consumati:** \`${subagentsTokens.toLocaleString()}\``
          );
        }
        item.iconPath = new vscode.ThemeIcon(
          'organization',
          new vscode.ThemeColor('charts.purple')
        );
        return item;
      }

      case 'file': {
        const { file } = element;
        const item = new vscode.TreeItem(
          file.name,
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'artifactFile';
        item.description = this.dataService.formatRelativeAge(file.updatedAt);
        item.tooltip = file.filePath;
        item.resourceUri = vscode.Uri.file(file.filePath);
        item.command = {
          command: 'vscode.open',
          title: 'Open File',
          arguments: [vscode.Uri.file(file.filePath)],
        };
        return item;
      }

      case 'customizationsGroup': {
        const count = element.project.customizationFiles.length;
        const item = new vscode.TreeItem(
          '.agents Customizations',
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'customizationsGroup';
        item.description = `(${count})`;
        item.iconPath = new vscode.ThemeIcon(
          'settings-gear',
          new vscode.ThemeColor('charts.yellow')
        );
        return item;
      }

      case 'customizationFile': {
        const owningFolder = this.dataService.resolveOwningFolderPath(
          element.project.folderPaths,
          element.filePath
        );
        const relativeLabel = owningFolder
          ? path.relative(owningFolder, element.filePath).replace(/\\/g, '/')
          : path.basename(element.filePath);
        const item = new vscode.TreeItem(
          relativeLabel,
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'customizationFile';
        item.tooltip = new vscode.MarkdownString(
          `**⚙️ ${relativeLabel}**\n\n` +
            `- **Progetto:** \`${element.project.name}\`\n` +
            (owningFolder
              ? `- **Cartella sorgente:** \`${owningFolder}\`\n`
              : '') +
            `- **Percorso file:** \`${element.filePath}\``
        );
        item.resourceUri = vscode.Uri.file(element.filePath);
        item.command = {
          command: 'vscode.open',
          title: 'Open Customization File',
          arguments: [vscode.Uri.file(element.filePath)],
        };
        return item;
      }
    }
  }

  /**
   * Restituisce i nodi figli di un elemento dell'albero (o i nodi radice se `element` è `undefined`).
   */
  public async getChildren(
    element?: ProjectTreeNode
  ): Promise<ProjectTreeNode[]> {
    // 1. Nodi radice: elenco dei Progetti seguito dai gruppi "Conversations" e "Untitled Conversations"
    if (!element) {
      const projects = await this.dataService.getProjects();
      const allConversations = await this.dataService.getConversations();

      const rootNodes: ProjectTreeNode[] = projects.map((project) => ({
        kind: 'project',
        project,
      }));

      // Filtra le conversazioni non legate a progetti ("outside-of-project")
      const standaloneAll = allConversations.filter(
        (c) => !c.projectId || c.projectId === 'outside-of-project'
      );

      // Separa quelle con titolo esplicito in .pbtxt (mostrate nella sezione "Conversations")
      // da quelle senza titolo in .pbtxt (raccolte in "Untitled Conversations")
      const titledStandalone = standaloneAll.filter((c) => c.hasExplicitTitle);
      const untitledStandalone = standaloneAll.filter(
        (c) => !c.hasExplicitTitle
      );

      if (titledStandalone.length > 0) {
        rootNodes.push({
          kind: 'standaloneGroup',
          title: 'Conversations',
          conversations: titledStandalone,
          expanded: true,
        });
      }

      if (untitledStandalone.length > 0) {
        rootNodes.push({
          kind: 'standaloneGroup',
          title: 'Untitled Conversations',
          conversations: untitledStandalone,
          expanded: false,
        });
      }

      return rootNodes;
    }

    // 2. Figli di un Progetto: tutte le sue conversazioni + eventuale cartella ".agents Customizations"
    if (element.kind === 'project') {
      const children: ProjectTreeNode[] = element.project.conversations.map(
        (conversation) => ({
          kind: 'conversation',
          conversation,
        })
      );

      if (element.project.customizationFiles.length > 0) {
        children.push({
          kind: 'customizationsGroup',
          project: element.project,
        });
      }
      return children;
    }

    // 3. Figli di un gruppo standalone ("Conversations" o "Untitled Conversations")
    if (element.kind === 'standaloneGroup') {
      return element.conversations.map((conversation) => ({
        kind: 'conversation',
        conversation,
      }));
    }

    // 4. Figli di una Conversazione: pulsante Viewer + Artifacts + Scratch + Subagents
    if (element.kind === 'conversation') {
      const children: ProjectTreeNode[] = [
        { kind: 'transcript', conversation: element.conversation },
      ];
      if (element.conversation.artifacts.length > 0) {
        children.push({
          kind: 'artifactsGroup',
          conversation: element.conversation,
        });
      }
      if (element.conversation.scratchFiles.length > 0) {
        children.push({
          kind: 'scratchGroup',
          conversation: element.conversation,
        });
      }
      if (element.conversation.subagents.length > 0) {
        children.push({
          kind: 'subagentsGroup',
          conversation: element.conversation,
        });
      }
      return children;
    }

    // 5. Figli della cartella Artifacts
    if (element.kind === 'artifactsGroup') {
      return element.conversation.artifacts.map((file) => ({
        kind: 'file',
        file,
        conversation: element.conversation,
      }));
    }

    // 6. Figli della cartella Scratch Files
    if (element.kind === 'scratchGroup') {
      return element.conversation.scratchFiles.map((file) => ({
        kind: 'file',
        file,
        conversation: element.conversation,
      }));
    }

    // 7. Figli della cartella Subagents
    if (element.kind === 'subagentsGroup') {
      return element.conversation.subagents.map((sub) => ({
        kind: 'conversation',
        conversation: sub,
      }));
    }

    // 8. Figli della cartella .agents Customizations
    if (element.kind === 'customizationsGroup') {
      return element.project.customizationFiles.map((filePath) => ({
        kind: 'customizationFile',
        filePath,
        project: element.project,
      }));
    }

    return [];
  }
}

/**
 * Provider di decorazioni (`vscode.FileDecorationProvider`) che permette di mostrare
 * a destra delle conversazioni un badge giallo (`charts.yellow`, max 2 caratteri, es. `2d`, `5d`, `1M`)
 * quando l'impostazione `antigravityManager.yellowConversationBadge` è attiva.
 *
 * Nota: In VS Code, quando una `FileDecoration` imposta `color`, il workbench colora in giallo
 * sia il badge a destra sia l'etichetta della riga. Per questo motivo è controllabile tramite setting.
 */
export class AntigravityDecorationProvider
  implements vscode.FileDecorationProvider
{
  private _onDidChangeFileDecorations = new vscode.EventEmitter<
    vscode.Uri | vscode.Uri[] | undefined
  >();
  readonly onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;

  /**
   * Notifica a VS Code di ricalcolare le decorazioni dei nodi conversazione.
   */
  public refresh(): void {
    this._onDidChangeFileDecorations.fire(undefined);
  }

  public provideFileDecoration(
    uri: vscode.Uri
  ): vscode.ProviderResult<vscode.FileDecoration> {
    if (uri.scheme !== ANTIGRAVITY_CONV_URI_SCHEME) {
      return undefined;
    }

    const params = new URLSearchParams(uri.query);
    const badge = params.get('badge') || '';
    const age = params.get('age') || '';

    if (!badge) {
      return undefined;
    }

    return new vscode.FileDecoration(
      badge.slice(0, 2),
      `Ultimo aggiornamento: ${age}`,
      new vscode.ThemeColor('charts.yellow')
    );
  }
}
