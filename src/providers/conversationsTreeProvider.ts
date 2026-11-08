import * as vscode from 'vscode';
import { AntigravityDataService } from '../services/antigravityDataService';
import { ArtifactInfo, ConversationSummary } from '../types';

/**
 * Unione discriminata (`kind`) per i nodi di una vista dedicata alle sole conversazioni.
 * Mantenuta per modularità ed eventuale riutilizzo in viste secondarie.
 */
export type ConversationTreeNode =
  | { kind: 'conversation'; conversation: ConversationSummary }
  | { kind: 'transcript'; conversation: ConversationSummary }
  | { kind: 'artifactsGroup'; conversation: ConversationSummary }
  | { kind: 'scratchGroup'; conversation: ConversationSummary }
  | { kind: 'subagentsGroup'; conversation: ConversationSummary }
  | { kind: 'file'; file: ArtifactInfo; conversation: ConversationSummary };

/**
 * Provider TreeView secondario per elencare esclusivamente le conversazioni standalone
 * (`outside-of-project`), speculare alla logica dei nodi conversazione in `ProjectsTreeProvider`.
 */
export class ConversationsTreeProvider
  implements vscode.TreeDataProvider<ConversationTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ConversationTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly dataService: AntigravityDataService) {}

  /**
   * Richiede il ridisegno completo della TreeView delle conversazioni.
   */
  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  /**
   * Costruisce il `vscode.TreeItem` con icone colorate (`ThemeColor`) e conteggi tra parentesi.
   */
  public getTreeItem(element: ConversationTreeNode): vscode.TreeItem {
    switch (element.kind) {
      case 'conversation': {
        const conv = element.conversation;
        const ageText = this.dataService.formatRelativeAge(conv.updatedAt);
        const item = new vscode.TreeItem(
          conv.title,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'conversation';
        item.description = `🕒 ${ageText}`;
        item.tooltip = new vscode.MarkdownString(
          `**💬 ${conv.title}**\n\n` +
            `- **Ultimo aggiornamento:** \`${ageText}\` (${conv.updatedAt.toLocaleString()})\n` +
            `- **ID:** \`${conv.id}\`\n` +
            `- **Project:** ${conv.projectName || 'Outside of Project'}\n` +
            `- **Steps:** ${conv.stepCount}\n` +
            `- **Artifacts:** ${conv.artifacts.length}\n` +
            `- **Subagents:** ${conv.subagents.length}`
        );
        item.iconPath = new vscode.ThemeIcon(
          conv.isSubagent ? 'hubot' : 'comment-discussion',
          new vscode.ThemeColor(
            conv.isSubagent ? 'charts.purple' : 'charts.yellow'
          )
        );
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
          count > 0
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.None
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
          count > 0
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None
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
    }
  }

  /**
   * Restituisce i nodi figli per ogni elemento dell'albero.
   */
  public async getChildren(
    element?: ConversationTreeNode
  ): Promise<ConversationTreeNode[]> {
    if (!element) {
      const conversations = await this.dataService.getConversations();
      const standalone = conversations.filter(
        (c) => !c.projectId || c.projectId === 'outside-of-project'
      );
      return standalone.map((conversation) => ({
        kind: 'conversation',
        conversation,
      }));
    }

    if (element.kind === 'conversation') {
      const children: ConversationTreeNode[] = [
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

    if (element.kind === 'artifactsGroup') {
      return element.conversation.artifacts.map((file) => ({
        kind: 'file',
        file,
        conversation: element.conversation,
      }));
    }

    if (element.kind === 'scratchGroup') {
      return element.conversation.scratchFiles.map((file) => ({
        kind: 'file',
        file,
        conversation: element.conversation,
      }));
    }

    if (element.kind === 'subagentsGroup') {
      return element.conversation.subagents.map((sub) => ({
        kind: 'conversation',
        conversation: sub,
      }));
    }

    return [];
  }
}
