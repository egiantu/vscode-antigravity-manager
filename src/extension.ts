import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  AntigravityDecorationProvider,
  ProjectsTreeProvider,
  ProjectTreeNode,
} from './providers/projectsTreeProvider';
import {
  ResourcesTreeProvider,
  ResourceTreeNode,
} from './providers/resourcesTreeProvider';
import { AntigravityDataService } from './services/antigravityDataService';
import { ConversationSummary, ProjectInfo } from './types';
import { ConversationWebviewPanel } from './webview/conversationWebviewPanel';

type AnyTreeNode = ProjectTreeNode | ResourceTreeNode;

const GROUP_BY_PROJECT_STATE_KEY = 'antigravityManager.resourcesGroupByProject';

/**
 * Funzione helper per estrarre l'oggetto `ConversationSummary` a partire da un nodo
 * di una delle TreeView (`ProjectTreeNode` o `ResourceTreeNode`) oppure direttamente da un `ConversationSummary`.
 */
function extractConversationFromNode(
  node?: AnyTreeNode | ConversationSummary
): ConversationSummary | undefined {
  if (!node) {
    return undefined;
  }
  if ('kind' in node) {
    if (node.kind === 'brainFile') {
      return node.entry.conversation;
    }
    if ('conversation' in node) {
      return node.conversation;
    }
    return undefined;
  }
  if ('id' in node) {
    return node;
  }
  return undefined;
}

/**
 * Funzione helper per estrarre il `ProjectInfo` associato a un nodo di una delle due TreeView
 * (Progetto diretto, gruppo Progetto nella vista inversa, Artifact, Scratch, Subagent, Customizzazione o Backup).
 */
function extractProjectFromNode(node?: AnyTreeNode): ProjectInfo | undefined {
  if (!node || !('kind' in node)) {
    return undefined;
  }
  if (node.kind === 'project') {
    return node.project;
  }
  if (node.kind === 'categoryProjectGroup') {
    return node.project;
  }
  if (node.kind === 'brainFile') {
    return node.entry.project;
  }
  if (node.kind === 'customizationFile') {
    return 'info' in node ? node.info.project : node.project;
  }
  if ('project' in node && node.project) {
    return node.project;
  }
  return undefined;
}

/**
 * Entry point principale dell'estensione VS Code `vscode-antigravity-manager`.
 *
 * Viene invocato da VS Code all'attivazione dell'estensione e si occupa di:
 * 1. Istanziare `AntigravityDataService`, `ProjectsTreeProvider` e `AntigravityDecorationProvider`.
 * 2. Registrare la TreeView `antigravityProjects` ("Projects & Conversations") nella Activity Bar.
 * 3. Registrare il `FileDecorationProvider` per i badge/colori gialli opzionali sulle conversazioni.
 * 4. Registrare tutti i comandi utente dichiarati in `package.json`:
 *    - Apertura Webview (`openConversationWebview`)
 *    - Rinomina titolo in `.pbtxt` (`renameConversation`)
 *    - Spostamento tra progetti con backup (`moveConversation`)
 *    - Eliminazione conversazione con popup modale di conferma e backup (`deleteConversation`)
 *    - Apertura file raw `transcript.jsonl` e `.pbtxt`
 *    - Ricerca full-text globale e gestione cartelle progetto.
 */
export function activate(context: vscode.ExtensionContext): void {
  const dataService = new AntigravityDataService();
  const initialGroupByProject = context.globalState.get<boolean>(
    GROUP_BY_PROJECT_STATE_KEY,
    false
  );
  void vscode.commands.executeCommand(
    'setContext',
    GROUP_BY_PROJECT_STATE_KEY,
    initialGroupByProject
  );

  const projectsProvider = new ProjectsTreeProvider(dataService);
  const resourcesProvider = new ResourcesTreeProvider(
    dataService,
    initialGroupByProject
  );
  const decorationProvider = new AntigravityDecorationProvider();

  /**
   * Invalida la cache su disco e aggiorna entrambe le TreeView e le decorazioni (badge gialli).
   */
  const refreshAll = () => {
    dataService.invalidateCache();
    projectsProvider.refresh();
    resourcesProvider.refresh();
    decorationProvider.refresh();
  };

  // Registrazione delle due TreeView ("Projects & Conversations" e "Artifacts & Resources") e del FileDecorationProvider
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider(
      'antigravityProjects',
      projectsProvider
    ),
    vscode.window.registerTreeDataProvider(
      'antigravityResources',
      resourcesProvider
    ),
    vscode.window.registerFileDecorationProvider(decorationProvider)
  );

  // Ricarica automaticamente la vista quando cambiano le impostazioni di `antigravityManager`
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('antigravityManager')) {
        refreshAll();
      }
    })
  );

  // Comandi di Refresh e switch raggruppamento nel pannello inverso "Artifacts & Resources"
  const setResourcesGroupMode = async (grouped: boolean) => {
    await context.globalState.update(GROUP_BY_PROJECT_STATE_KEY, grouped);
    await vscode.commands.executeCommand(
      'setContext',
      GROUP_BY_PROJECT_STATE_KEY,
      grouped
    );
    resourcesProvider.setGroupByProject(grouped);
  };

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.refreshConversations',
      refreshAll
    ),
    vscode.commands.registerCommand(
      'antigravityManager.refreshProjects',
      refreshAll
    ),
    vscode.commands.registerCommand(
      'antigravityManager.refreshResources',
      refreshAll
    ),
    vscode.commands.registerCommand(
      'antigravityManager.groupResourcesByProject',
      () => setResourcesGroupMode(true)
    ),
    vscode.commands.registerCommand(
      'antigravityManager.flattenResourcesByDate',
      () => setResourcesGroupMode(false)
    )
  );

  // Comandi per la gestione degli snapshot di Backup nel pannello inverso
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.revealBackupFolder',
      async (node?: AnyTreeNode) => {
        if (node && 'kind' in node && node.kind === 'backup') {
          await vscode.commands.executeCommand(
            'revealFileInOS',
            vscode.Uri.file(node.backup.folderPath)
          );
        }
      }
    ),
    vscode.commands.registerCommand(
      'antigravityManager.deleteBackup',
      async (node?: AnyTreeNode) => {
        if (!node || !('kind' in node) || node.kind !== 'backup') {
          return;
        }
        const b = node.backup;
        const confirmBtn = 'Elimina Backup';
        const choice = await vscode.window.showWarningMessage(
          `Vuoi eliminare definitivamente il backup "${b.title}"?`,
          {
            modal: true,
            detail:
              `Cartella: ${b.folderName}\n` +
              `Operazione: ${b.operation}\n` +
              `Progetto: ${b.projectName || 'Outside of Project'}\n` +
              `Percorso: ${b.folderPath}`,
          },
          confirmBtn
        );
        if (choice !== confirmBtn) {
          return;
        }
        try {
          await dataService.deleteBackup(b.folderPath);
          refreshAll();
          vscode.window.showInformationMessage(
            `Backup "${b.folderName}" eliminato.`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(
            `Impossibile eliminare il backup: ${msg}`
          );
        }
      }
    )
  );

  // Comando: Apri il Conversation Viewer interattivo (Webview)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openConversationWebview',
      async (node?: AnyTreeNode | ConversationSummary) => {
        let conversation = extractConversationFromNode(node);

        if (!conversation) {
          const all = await dataService.getConversations();
          const picked = await vscode.window.showQuickPick(
            all.map((c) => ({
              label: c.title,
              description: `${c.projectName || 'Conversations'} • (${c.stepCount} steps)`,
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

  // Comando: Rinomina il titolo di una conversazione (scrive in ~/.gemini/antigravity/annotations/<cid>.pbtxt)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.renameConversation',
      async (node?: AnyTreeNode) => {
        const conv = extractConversationFromNode(node);
        if (!conv) {
          return;
        }
        const newTitle = await vscode.window.showInputBox({
          prompt: `Rename conversation (${conv.id.slice(0, 8)}) in annotations/${conv.id}.pbtxt`,
          value: conv.hasExplicitTitle ? conv.title : '',
          placeHolder: 'Enter the new title for the sidebar...',
        });
        if (!newTitle || !newTitle.trim()) {
          return;
        }
        const ok = await dataService.updateConversationTitle(
          conv.id,
          newTitle.trim()
        );
        if (ok) {
          refreshAll();
          vscode.window.showInformationMessage(
            `Title updated to: "${newTitle.trim()}"`
          );
        } else {
          vscode.window.showErrorMessage(
            `Unable to update file ${conv.annotationPath}`
          );
        }
      }
    )
  );

  // Comando: Elimina una conversazione con popup modale di conferma e opzione di Backup automatico
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.deleteConversation',
      async (node?: AnyTreeNode) => {
        let conv = extractConversationFromNode(node);
        if (!conv) {
          const all = await dataService.getConversations();
          const picked = await vscode.window.showQuickPick(
            all.map((c) => ({
              label: c.title,
              description: `${c.projectName || 'Conversations'} • (${c.stepCount} steps)`,
              conversation: c,
            })),
            { placeHolder: 'Seleziona la conversazione da eliminare' }
          );
          conv = picked?.conversation;
        }

        if (!conv) {
          return;
        }

        const subagentIds = conv.subagents.map((s) => s.id);
        const subagentNote =
          subagentIds.length > 0
            ? `\n• Subagenti collegati che verranno rimossi: ${subagentIds.length}`
            : '';

        const detailMsg =
          `ID: ${conv.id}\n` +
          `Progetto: ${conv.projectName || 'Conversations (Outside of Project)'}\n` +
          `Steps: ${conv.stepCount} | Artifacts: ${conv.artifacts.length}${subagentNote}\n\n` +
          `Verranno eliminati:\n` +
          `- conversations/${conv.id}.db\n` +
          `- annotations/${conv.id}.pbtxt\n` +
          `- brain/${conv.id}/`;

        const btnDeleteWithBackup = 'Elimina (con Backup)';
        const btnDeleteNoBackup = 'Elimina definitivamente (senza Backup)';

        const choice = await vscode.window.showWarningMessage(
          `Sei sicuro di voler eliminare la conversazione "${conv.title}"?`,
          { modal: true, detail: detailMsg },
          btnDeleteWithBackup,
          btnDeleteNoBackup
        );

        if (!choice) {
          return;
        }

        const createBackup = choice === btnDeleteWithBackup;

        try {
          const { removedItems, backupPath } =
            await dataService.deleteConversation(
              conv.id,
              createBackup,
              subagentIds
            );
          refreshAll();

          const backupInfo = backupPath
            ? ` (Backup salvato in: ${backupPath})`
            : '';
          vscode.window.showInformationMessage(
            `Conversazione "${conv.title}" eliminata [${removedItems.join(', ')}]${backupInfo}`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(
            `Errore durante l'eliminazione della conversazione: ${msg}`
          );
        }
      }
    )
  );

  // Comando: Sposta una conversazione in un altro Progetto (con Backup automatico)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.moveConversation',
      async (node?: AnyTreeNode) => {
        let srcConv = extractConversationFromNode(node);
        if (!srcConv) {
          const all = await dataService.getConversations();
          const picked = await vscode.window.showQuickPick(
            all.map((c) => ({
              label: c.title,
              description: `${c.projectName || 'Conversations'} • (${c.stepCount} steps)`,
              conversation: c,
            })),
            {
              placeHolder: 'Select the source conversation to move',
            }
          );
          srcConv = picked?.conversation;
        }

        if (!srcConv) {
          return;
        }

        const backupDefault = vscode.workspace
          .getConfiguration('antigravityManager')
          .get<boolean>('backupBeforeModify', true);

        const projects = await dataService.getProjects();
        const projectItems = [
          ...projects
            .filter((p) => p.id !== srcConv!.projectId)
            .map((p) => ({
              label: `$(folder) ${p.name}`,
              description: `(${p.conversations.length} conversations) • ${p.folderPath || p.id}`,
              projectId: p.id,
              projectName: p.name,
            })),
          ...(srcConv.projectId !== 'outside-of-project'
            ? [
                {
                  label: '$(comment-multiple) Conversations (Outside of Project)',
                  description: 'Remove project association',
                  projectId: 'outside-of-project',
                  projectName: 'Conversations',
                },
              ]
            : []),
        ];

        const targetProj = await vscode.window.showQuickPick(projectItems, {
          placeHolder: `Select the destination Project for "${srcConv.title}"`,
        });

        if (!targetProj) {
          return;
        }

        try {
          const { backupPath, updatedProtoInPlace, updatedStores } =
            await dataService.assignConversationToProject(
              srcConv.id,
              targetProj.projectId,
              backupDefault
            );
          refreshAll();

          const storesMsg =
            updatedStores && updatedStores.length > 0
              ? `Updated stores: ${updatedStores.join(', ')}`
              : updatedProtoInPlace
                ? 'agyhub_summaries_proto.pb updated'
                : 'local override saved';
          const bkpMsg = backupPath
            ? ` | Backup: ${path.basename(backupPath)}`
            : '';
          vscode.window.showInformationMessage(
            `Conversation "${srcConv.title}" moved to "${targetProj.projectName}" (${storesMsg}${bkpMsg}).`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(
            `Error while moving conversation: ${msg}`
          );
        }
      }
    )
  );

  // Comando: Apri il file raw transcript.jsonl nell'editor di VS Code
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openTranscriptFile',
      async (node?: AnyTreeNode) => {
        const conv = extractConversationFromNode(node);
        const transcriptPath = conv?.transcriptPath;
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

  // Comando: Apri il file raw di annotazione (.pbtxt) nell'editor di VS Code
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openAnnotationFile',
      async (node?: AnyTreeNode) => {
        const conv = extractConversationFromNode(node);
        const annotPath = conv?.annotationPath;
        if (annotPath && fs.existsSync(annotPath)) {
          const doc = await vscode.workspace.openTextDocument(
            vscode.Uri.file(annotPath)
          );
          await vscode.window.showTextDocument(doc, { preview: false });
        } else {
          vscode.window.showWarningMessage(
            'File .pbtxt non trovato in annotations/ per questa conversazione.'
          );
        }
      }
    )
  );

  // Comando: Ricerca globale full-text in tutte le conversazioni (transcript.jsonl) e negli Artifacts (.md)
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
          if (fs.existsSync(conv.transcriptPath)) {
            const raw = await fs.promises.readFile(conv.transcriptPath, 'utf-8');
            if (
              conv.title.toLowerCase().includes(qLower) ||
              raw.toLowerCase().includes(qLower)
            ) {
              results.push({
                label: `$(comment-discussion) ${conv.title}`,
                description: `${conv.projectName || 'Conversations'} • ${conv.id.slice(0, 8)}`,
                detail: conv.transcriptPath,
                action: async () => {
                  await ConversationWebviewPanel.createOrShow(dataService, conv);
                },
              });
            }
          }

          for (const artifact of conv.artifacts) {
            try {
              const content = await fs.promises.readFile(
                artifact.filePath,
                'utf-8'
              );
              if (content.toLowerCase().includes(qLower)) {
                results.push({
                  label: `$(file) ${artifact.name}`,
                  description: `Artifact in "${conv.title}" (${conv.projectName || 'Conversations'})`,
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
              // Ignora eventuali file binari (es. immagini) o non leggibili come UTF-8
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

  // Comando: Apri la cartella del Progetto nella finestra corrente di VS Code
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openProjectFolder',
      async (node?: AnyTreeNode) => {
        const project = extractProjectFromNode(node);
        if (project?.folderPath) {
          await vscode.commands.executeCommand(
            'vscode.openFolder',
            vscode.Uri.file(project.folderPath),
            { forceNewWindow: false }
          );
        }
      }
    )
  );

  // Comando: Apri la cartella del Progetto in una nuova finestra di VS Code
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.openProjectNewWindow',
      async (node?: AnyTreeNode) => {
        const project = extractProjectFromNode(node);
        if (project?.folderPath) {
          await vscode.commands.executeCommand(
            'vscode.openFolder',
            vscode.Uri.file(project.folderPath),
            { forceNewWindow: true }
          );
        }
      }
    )
  );

  // Comando: Aggiungi manualmente una cartella Progetto esistente alle impostazioni globali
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
          refreshAll();
          vscode.window.showInformationMessage(
            `Progetto aggiunto: ${folderPath}`
          );
        }
      }
    )
  );

  // Comando: Elimina un Progetto vuoto e ripulisce tutti i metadati associati (con opzione di Backup)
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'antigravityManager.deleteProject',
      async (node?: AnyTreeNode) => {
        dataService.invalidateCache();
        const allProjects = await dataService.getProjects();

        let project = extractProjectFromNode(node);
        if (project) {
          project =
            allProjects.find((p) => p.id === project!.id) ?? project;
        } else {
          const emptyProjects = allProjects.filter((p) => p.isEmpty);
          if (emptyProjects.length === 0) {
            vscode.window.showInformationMessage(
              'Nessun progetto vuoto disponibile per l\'eliminazione.'
            );
            return;
          }

          const picked = await vscode.window.showQuickPick(
            emptyProjects.map((p) => ({
              label: `$(folder) ${p.name}`,
              description: `(0 conversazioni) • ${p.folderPath || p.id}`,
              detail: p.configFilePath
                ? `Config: ${p.configFilePath}`
                : 'Origine: Impostazioni VS Code (additionalProjectPaths)',
              project: p,
            })),
            {
              placeHolder: 'Seleziona il progetto vuoto da eliminare',
            }
          );
          project = picked?.project;
        }

        if (!project) {
          return;
        }

        if (!project.isEmpty || project.conversations.length > 0) {
          vscode.window.showWarningMessage(
            `Il progetto "${project.name}" contiene ancora conversazioni o subagenti e non può essere eliminato. Sposta o elimina prima le conversazioni.`
          );
          return;
        }

        const internalDirs = dataService.getInternalProjectFoldersToRemove(
          project,
          allProjects
        );
        const internalSet = new Set(
          internalDirs.map((d) => path.resolve(d).toLowerCase())
        );
        const untouchedExternalDirs = project.folderPaths.filter(
          (fp) => fp && !internalSet.has(path.resolve(fp).toLowerCase())
        );

        const removeLines: string[] = [];
        if (project.source === 'custom') {
          removeLines.push(
            `- Voce in impostazioni VS Code: antigravityManager.additionalProjectPaths`
          );
        } else {
          removeLines.push(
            `- File configurazione: ${project.configFilePath || `~/.gemini/config/projects/${project.id}.json`}`
          );
          for (const d of internalDirs) {
            removeLines.push(`- Cartella interna Antigravity: ${d}`);
          }
          removeLines.push(
            `- Eventuali riferimenti orfani in conversation_summaries.db, agyhub_summaries_proto.pb e overrides`
          );
        }

        const untouchedNote =
          untouchedExternalDirs.length > 0
            ? `\n\nCartelle repository/workspace che NON verranno toccate:\n` +
              untouchedExternalDirs.map((d) => `✓ ${d}`).join('\n')
            : '';

        const detailMsg =
          `Progetto: ${project.name}\n` +
          `Project ID: ${project.id}\n` +
          `Conversazioni: 0 (vuoto)\n\n` +
          `Verranno rimossi/puliti:\n` +
          `${removeLines.join('\n')}` +
          untouchedNote;

        const btnDeleteWithBackup = 'Elimina Progetto (con Backup)';
        const btnDeleteNoBackup = 'Elimina definitivamente (senza Backup)';

        const choice = await vscode.window.showWarningMessage(
          `Sei sicuro di voler eliminare il progetto vuoto "${project.name}"?`,
          { modal: true, detail: detailMsg },
          btnDeleteWithBackup,
          btnDeleteNoBackup
        );

        if (!choice) {
          return;
        }

        const createBackup = choice === btnDeleteWithBackup;

        try {
          const { removedItems, backupPath } =
            await dataService.deleteEmptyProject(project.id, createBackup);
          refreshAll();

          const backupInfo = backupPath
            ? ` (Backup salvato in: ${backupPath})`
            : '';
          vscode.window.showInformationMessage(
            `Progetto "${project.name}" eliminato [${removedItems.join(', ')}]${backupInfo}`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          vscode.window.showErrorMessage(
            `Errore durante l'eliminazione del progetto: ${msg}`
          );
        }
      }
    )
  );
}

/**
 * Funzione invocata da VS Code alla disattivazione dell'estensione.
 */
export function deactivate(): void {}
