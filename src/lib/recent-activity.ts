export interface RecentActivityItem {
  id: string;
  kind: "document" | "maintenance";
  title: string;
  category: string;
  date: Date;
  actor: string | null;
  href: string;
}

export interface RecentDocumentInput {
  id: string;
  title: string;
  createdAt: Date;
  uploadedBy: string | null;
  category: { name: string } | null;
}

export interface RecentMaintenanceInput {
  id: string;
  title: string;
  category: string;
  performedAt: Date;
  performedBy: string | null;
}

/** Combine recent archive filings and maintenance records into one descending feed. */
export function buildRecentPropertyActivity(
  input: {
    documents: RecentDocumentInput[];
    maintenance: RecentMaintenanceInput[];
  },
  limit = 6
): RecentActivityItem[] {
  const items: RecentActivityItem[] = [
    ...input.documents.map((doc) => ({
      id: `doc-${doc.id}`,
      kind: "document" as const,
      title: doc.title,
      category: doc.category?.name || "Archive",
      date: doc.createdAt,
      actor: doc.uploadedBy,
      href: `/documents/${doc.id}`,
    })),
    ...input.maintenance.map((rec) => ({
      id: `maint-${rec.id}`,
      kind: "maintenance" as const,
      title: rec.title,
      category: rec.category || "Maintenance",
      date: rec.performedAt,
      actor: rec.performedBy,
      href: "/maintenance",
    })),
  ];

  return items
    .sort((left, right) => {
      const diff = right.date.getTime() - left.date.getTime();
      return diff !== 0 ? diff : left.id.localeCompare(right.id);
    })
    .slice(0, limit);
}
