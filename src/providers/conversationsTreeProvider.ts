import * as vscode from 'vscode';
import { AntigravityDataService } from '../services/antigravityDataService';
import { ArtifactInfo, ConversationSummary } from '../types';

export type ConversationTreeNode =
  | { kind: 'conversation'; conversation: ConversationSummary }
  | { kind: 'transcript'; conversation: ConversationSummary }
  | { kind: 'artifactsGroup'; conversation: ConversationSummary }
  | { kind: 'scratchGroup'; conversation: ConversationSummary }
  | { kind: 'file'; file: ArtifactInfo; conversation: ConversationSummary };

export class ConversationsTreeProvider
  implements vscode.TreeDataProvider<ConversationTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ConversationTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly dataService: AntigravityDataService) {}

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: ConversationTreeNode): vscode.TreeItem {
    switch (element.kind) {
      case 'conversation': {
        const conv = element.conversation;
        const item = new vscode.TreeItem(
          conv.title,
          vscode.TreeItemCollapsibleState.Collapsed
        );
        item.contextValue = 'conversation';
        item.description = `${conv.stepCount} steps • ${conv.updatedAt.toLocaleDateString()}`;
        item.tooltip = new vscode.MarkdownString(
          `**${conv.title}**\n\n` +
            `- **ID:** \`${conv.id}\`\n` +
            `- **Steps:** ${conv.stepCount}\n` +
            `- **Artifacts:** ${conv.artifacts.length}\n` +
            `- **Scratch files:** ${conv.scratchFiles.length}\n` +
            `- **Updated:** ${conv.updatedAt.toLocaleString()}`
        );
        item.iconPath = new vscode.ThemeIcon('comment-discussion');
        return item;
      }

      case 'transcript': {
        const conv = element.conversation;
        const item = new vscode.TreeItem(
          'Interactive Transcript Viewer',
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'transcript';
        item.description = `${conv.stepCount} steps`;
        item.iconPath = new vscode.ThemeIcon('book');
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
          `Artifacts (${count})`,
          count > 0
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'artifactsGroup';
        item.iconPath = new vscode.ThemeIcon('files');
        return item;
      }

      case 'scratchGroup': {
        const count = element.conversation.scratchFiles.length;
        const item = new vscode.TreeItem(
          `Scratch Files (${count})`,
          count > 0
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'scratchGroup';
        item.iconPath = new vscode.ThemeIcon('beaker');
        return item;
      }

      case 'file': {
        const { file } = element;
        const item = new vscode.TreeItem(
          file.name,
          vscode.TreeItemCollapsibleState.None
        );
        item.contextValue = 'artifactFile';
        item.description = file.updatedAt.toLocaleTimeString();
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

  public async getChildren(
    element?: ConversationTreeNode
  ): Promise<ConversationTreeNode[]> {
    if (!element) {
      const conversations = await this.dataService.getConversations();
      return conversations.map((conversation) => ({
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

    return [];
  }
}

