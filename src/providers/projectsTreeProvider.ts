import * as path from 'path';
import * as vscode from 'vscode';
import { AntigravityDataService } from '../services/antigravityDataService';
import { ProjectInfo } from '../types';

export type ProjectTreeNode =
  | { kind: 'project'; project: ProjectInfo }
  | { kind: 'customizationFile'; filePath: string; project: ProjectInfo };

export class ProjectsTreeProvider
  implements vscode.TreeDataProvider<ProjectTreeNode>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ProjectTreeNode | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(private readonly dataService: AntigravityDataService) {}

  public refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  public getTreeItem(element: ProjectTreeNode): vscode.TreeItem {
    if (element.kind === 'project') {
      const { project } = element;
      const collapsible =
        project.customizationFiles.length > 0
          ? vscode.TreeItemCollapsibleState.Collapsed
          : vscode.TreeItemCollapsibleState.None;

      const item = new vscode.TreeItem(project.name, collapsible);
      item.contextValue = 'project';
      item.description =
        project.source === 'scratch'
          ? 'scratch'
          : path.dirname(project.folderPath);
      item.tooltip = new vscode.MarkdownString(
        `**${project.name}**\n\n` +
          `- **Path:** \`${project.folderPath}\`\n` +
          `- **Source:** ${project.source === 'scratch' ? 'Antigravity Scratch' : 'Custom Workspace'}\n` +
          `- **.agents Customizations:** ${project.customizationFiles.length}`
      );
      item.iconPath = new vscode.ThemeIcon(
        project.hasAgentsCustomization ? 'folder-library' : 'folder'
      );

      if (collapsible === vscode.TreeItemCollapsibleState.None) {
        item.command = {
          command: 'antigravityManager.openProjectNewWindow',
          title: 'Open Project in New Window',
          arguments: [element],
        };
      }
      return item;
    }

    const relativeLabel = path.relative(
      element.project.folderPath,
      element.filePath
    );
    const item = new vscode.TreeItem(
      relativeLabel,
      vscode.TreeItemCollapsibleState.None
    );
    item.contextValue = 'customizationFile';
    item.resourceUri = vscode.Uri.file(element.filePath);
    item.command = {
      command: 'vscode.open',
      title: 'Open Customization File',
      arguments: [vscode.Uri.file(element.filePath)],
    };
    return item;
  }

  public async getChildren(
    element?: ProjectTreeNode
  ): Promise<ProjectTreeNode[]> {
    if (!element) {
      const projects = await this.dataService.getProjects();
      return projects.map((project) => ({ kind: 'project', project }));
    }

    if (element.kind === 'project') {
      return element.project.customizationFiles.map((filePath) => ({
        kind: 'customizationFile',
        filePath,
        project: element.project,
      }));
    }

    return [];
  }
}

