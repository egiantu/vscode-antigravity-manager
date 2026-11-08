import * as fs from 'fs';
import * as vscode from 'vscode';
import {
  ConversationsTreeProvider,
  ConversationTreeNode,
} from './providers/conversationsTreeProvider';
import {
  ProjectsTreeProvider,
  ProjectTreeNode,
} from './providers/projectsTreeProvider';
import { AntigravityDataService } from './services/antigravityDataService';
import { ConversationSummary } from './types';
import { ConversationWebviewPanel } from './webview/conversationWebviewPanel';

export function activate(context: vscode.ExtensionContext): void {
  const dataService = new AntigravityDataService();
  const conversationsProvider = new ConversationsTreeProvider(dataService);
  const projectsProvider = new ProjectsTreeProvider(dataService);

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider(
      'antigravityConversations',
      conversationsProvider
    ),
    vscode.window.registerTreeDataProvider(
      'antigravityProjects',
      projectsProvider
    )
  );

  // Refresh Conversations
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.refreshConversations',
      () => {
        conversationsProvider.refresh();
      }
    )
  );

  // Refresh Projects
  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityManager.refreshProjects', () => {
      projectsProvider.refresh();
    })
  );

  // Open Conversation Viewer (Webview)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openConversationWebview',
      async (node?: ConversationTreeNode | ConversationSummary) => {
        let conversation: ConversationSummary | undefined;
        if (node && 'kind' in node) {
          conversation = node.conversation;
        } else if (node && 'id' in node) {
          conversation = node;
        }

        if (!conversation) {
          const all = await dataService.getConversations();
          const picked = await vscode.window.showQuickPick(
            all.map((c) => ({
              label: c.title,
              description: `${c.stepCount} steps • ${c.id.slice(0, 8)}`,
              conversation: c,
            })),
            { placeHolder: 'Seleziona una conversazione da aprire nel Viewer' }
          );
          conversation = picked?.conversation;
        }

        if (conversation) {
          await ConversationWebviewPanel.createOrShow(dataService, conversation);
        }
      }
    )
  );

  // Open Raw transcript.jsonl
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openTranscriptFile',
      async (node?: ConversationTreeNode) => {
        const transcriptPath = node?.conversation.transcriptPath;
        if (transcriptPath && fs.existsSync(transcriptPath)) {
          const doc = await vscode.workspace.openTextDocument(
            vscode.Uri.file(transcriptPath)
          );
          await vscode.window.showTextDocument(doc, { preview: false });
        } else {
          vscode.window.showWarningMessage(
            'File transcript.jsonl non trovato per questa conversazione.'
          );
        }
      }
    )
  );

  // Search across Conversations & Artifacts
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.searchConversations',
      async () => {
        const query = await vscode.window.showInputBox({
          prompt:
            'Cerca testo nelle conversazioni (transcript.jsonl) e negli artefatti (.md)',
          placeHolder: 'Inserisci una parola chiave...',
        });
        if (!query || !query.trim()) {
          return;
        }

        const qLower = query.trim().toLowerCase();
        const conversations = await dataService.getConversations();

        interface SearchResultItem extends vscode.QuickPickItem {
          action: () => Promise<void>;
        }

        const results: SearchResultItem[] = [];

        for (const conv of conversations) {
          // 1. Cerca nei passi del transcript
          if (fs.existsSync(conv.transcriptPath)) {
            const raw = await fs.promises.readFile(conv.transcriptPath, 'utf-8');
            if (raw.toLowerCase().includes(qLower)) {
              results.push({
                label: `$(comment-discussion) ${conv.title}`,
                description: `Transcript match • ${conv.id.slice(0, 8)}`,
                detail: conv.transcriptPath,
                action: async () => {
                  await ConversationWebviewPanel.createOrShow(dataService, conv);
                },
              });
            }
          }

          // 2. Cerca negli artefatti .md
          for (const artifact of conv.artifacts) {
            try {
              const content = await fs.promises.readFile(
                artifact.filePath,
                'utf-8'
              );
              if (content.toLowerCase().includes(qLower)) {
                results.push({
                  label: `$(file) ${artifact.name}`,
                  description: `Artifact in "${conv.title}"`,
                  detail: artifact.filePath,
                  action: async () => {
                    const doc = await vscode.workspace.openTextDocument(
                      vscode.Uri.file(artifact.filePath)
                    );
                    await vscode.window.showTextDocument(doc, {
                      preview: false,
                    });
                  },
                });
              }
            } catch {
              // Ignora file binari o non leggibili
            }
          }
        }

        if (results.length === 0) {
          vscode.window.showInformationMessage(
            `Nessun risultato trovato per "${query}".`
          );
          return;
        }

        const selected = await vscode.window.showQuickPick(results, {
          placeHolder: `${results.length} risultati per "${query}"`,
          matchOnDescription: true,
          matchOnDetail: true,
        });

        if (selected) {
          await selected.action();
        }
      }
    )
  );

  // Open Project in Current Window
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openProjectFolder',
      async (node?: ProjectTreeNode) => {
        if (node?.project) {
          await vscode.commands.executeCommand(
            'vscode.openFolder',
            vscode.Uri.file(node.project.folderPath),
            { forceNewWindow: false }
          );
        }
      }
    )
  );

  // Open Project in New Window
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openProjectNewWindow',
      async (node?: ProjectTreeNode) => {
        if (node?.project) {
          await vscode.commands.executeCommand(
            'vscode.openFolder',
            vscode.Uri.file(node.project.folderPath),
            { forceNewWindow: true }
          );
        }
      }
    )
  );

  // Add Existing Project Folder
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.addProjectFolder',
      async () => {
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: 'Aggiungi Progetto Antigravity',
        });

        if (!picked || picked.length === 0) {
          return;
        }

        const folderPath = picked[0].fsPath;
        const config = vscode.workspace.getConfiguration('antigravityManager');
        const current = config.get<string[]>('additionalProjectPaths', []);
        if (!current.includes(folderPath)) {
          await config.update(
            'additionalProjectPaths',
            [...current, folderPath],
            vscode.ConfigurationTarget.Global
          );
          projectsProvider.refresh();
          vscode.window.showInformationMessage(
            `Progetto aggiunto: ${folderPath}`
          );
        }
      }
    )
  );
}

export function deactivate(): void {}

