/** Flat entry returned by the API (directory listing) */
export interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
}

/** Tree node kept in the client-side cache */
export interface TreeNode {
  id: string;            // unique key for virtualizer (=== path)
  name: string;
  path: string;          // absolute path
  relativePath: string;
  type: "file" | "folder";
  extension: string;
  size?: number;
  modified?: string;
  depth: number;
  children?: TreeNode[];
  childrenLoaded: boolean;
  /** True when this node was just created and hasn't been confirmed by server yet */
  isOptimistic?: boolean;
}

/** Flattened visible tree node for rendering */
export interface FlatNode {
  node: TreeNode;
  depth: number;
  isExpanded: boolean;
}
