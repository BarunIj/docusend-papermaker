export interface DataroomIndexItem {
  id: string;
  name: string;
  orderIndex: number | null;
  parentId?: string | null;
  folderId?: string | null;
  type: "folder" | "document";
}

interface HierarchicalItem extends DataroomIndexItem {
  hierarchicalIndex: string;
  children: HierarchicalItem[];
}

/**
 * Sorts items by orderIndex first (nulls last), then by name
 */
function sortItems(items: DataroomIndexItem[]): DataroomIndexItem[] {
  return items.sort((a, b) => {
    // First sort by orderIndex (nulls go to the end)
    if (a.orderIndex !== null && b.orderIndex !== null) {
      if (a.orderIndex !== b.orderIndex) {
        return a.orderIndex - b.orderIndex;
      }
    } else if (a.orderIndex !== null) {
      return -1; // a comes first
    } else if (b.orderIndex !== null) {
      return 1; // b comes first
    }

    // Then sort by name
    return a.name.localeCompare(b.name);
  });
}

/**
 * Builds a hierarchical tree structure from flat items.
 *
 * Children are indexed by parent id once (O(n)) so we avoid re-scanning the
 * full item list for every node — important for large datarooms (thousands of
 * documents) where the previous O(n²) filtering became a bottleneck. Only
 * folders can have children; documents are always leaves.
 */
function buildHierarchy(items: DataroomIndexItem[]): HierarchicalItem[] {
  const childrenByParent = new Map<string | null, DataroomIndexItem[]>();
  for (const item of items) {
    const parentKey =
      (item.type === "folder" ? item.parentId : item.folderId) ?? null;
    const siblings = childrenByParent.get(parentKey);
    if (siblings) {
      siblings.push(item);
    } else {
      childrenByParent.set(parentKey, [item]);
    }
  }

  const build = (parentId: string | null): HierarchicalItem[] => {
    const children = childrenByParent.get(parentId) ?? [];
    const sortedChildren = sortItems(children);

    return sortedChildren.map((item) => ({
      ...item,
      hierarchicalIndex: "", // Will be set later
      children: item.type === "folder" ? build(item.id) : [],
    }));
  };

  return build(null);
}

/**
 * Assigns hierarchical indexes to items recursively
 */
function assignHierarchicalIndexes(
  items: HierarchicalItem[],
  prefix: string = "",
): void {
  items.forEach((item, index) => {
    const currentIndex = index + 1;
    item.hierarchicalIndex = prefix
      ? `${prefix}.${currentIndex}`
      : `${currentIndex}`;

    if (item.children.length > 0) {
      assignHierarchicalIndexes(item.children, item.hierarchicalIndex);
    }
  });
}

/**
 * Flattens the hierarchical tree back to a flat array with hierarchical indexes
 */
function flattenHierarchy(
  items: HierarchicalItem[],
  folderPath: string,
): Array<{
  id: string;
  hierarchicalIndex: string;
  type: "folder" | "document";
  folderPath: string;
}> {
  const result: Array<{
    id: string;
    hierarchicalIndex: string;
    type: "folder" | "document";
    folderPath: string;
  }> = [];

  items.forEach((item) => {
    result.push({
      id: item.id,
      hierarchicalIndex: item.hierarchicalIndex,
      type: item.type,
      folderPath,
    });

    if (item.children.length > 0) {
      result.push(
        ...flattenHierarchy(item.children, `${folderPath}/${item.name}`),
      );
    }
  });

  return result;
}

export function buildDataroomHierarchyIndex(items: DataroomIndexItem[]) {
  const hierarchy = buildHierarchy(items);
  assignHierarchicalIndexes(hierarchy);
  return flattenHierarchy(hierarchy, "");
}
