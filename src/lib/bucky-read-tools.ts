import { findArchiveDocumentsByPage } from "@/lib/archive-scan-search";
import { hybridSearch } from "@/lib/embeddings";
import { summarizeExpenseLedger } from "@/lib/expense-ledger";
import { prisma } from "@/lib/prisma";
import { parseStayDate, propertyToday } from "@/lib/stay-dates";

export const BUCKY_READ_TOOL_NAMES = new Set([
  "search_archive",
  "read_document",
  "lookup_property_records",
  "lookup_visits",
]);

export function isBuckyReadTool(name: string): boolean {
  return BUCKY_READ_TOOL_NAMES.has(name);
}

export const BUCKY_READ_TOOL_DECLARATIONS: Array<{
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
  };
}> = [
  {
    name: "search_archive",
    description:
      "Search family archive documents, scanned pages, and active family memories by keyword or topic. Use whenever you need records beyond what was pre-loaded in context.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search phrase, person, system, year, or topic",
        },
        category: {
          type: "string",
          description: "Optional exact category name or slug to narrow document matches",
        },
        limit: {
          type: "number",
          description: "Maximum documents to return (1-15, default 8)",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "read_document",
    description:
      "Read the summary, extracted text, metadata, and scanned pages for one family archive document ID.",
    parameters: {
      type: "object",
      properties: {
        documentId: {
          type: "string",
          description: "Exact archive document ID",
        },
        page: {
          type: "number",
          description: "Optional 1-based scanned page number to read in full",
        },
      },
      required: ["documentId"],
    },
  },
  {
    name: "lookup_property_records",
    description:
      "Look up live property records: installed assets/systems, maintenance history, S-Corp expenses (with totals by category/type/payer), or the family directory.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["assets", "maintenance", "expenses", "family"],
          description: "Which property record set to inspect",
        },
        query: {
          type: "string",
          description: "Optional keyword filter (system name, vendor, person, branch, description)",
        },
        year: {
          type: "number",
          description: "Optional 4-digit year filter for maintenance or expenses",
        },
        limit: {
          type: "number",
          description: "Maximum rows to return (1-25, default 12)",
        },
      },
      required: ["kind"],
    },
  },
  {
    name: "lookup_visits",
    description:
      "Look up upcoming or historical family visits/stays and available property rooms with capacities.",
    parameters: {
      type: "object",
      properties: {
        from: {
          type: "string",
          description: "Optional start date YYYY-MM-DD (defaults to today in Vermont)",
        },
        to: {
          type: "string",
          description: "Optional end date YYYY-MM-DD",
        },
        guestName: {
          type: "string",
          description: "Optional guest name filter",
        },
        roomName: {
          type: "string",
          description: "Optional room name filter",
        },
      },
      required: [],
    },
  },
];

function clampLimit(value: unknown, fallback: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Math.trunc(num), 1), max);
}

function optionalText(value: unknown, maxLength = 300): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, maxLength);
  return trimmed || null;
}

function optionalYear(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1900 || year > 2200) return null;
  return year;
}

async function runSearchArchive(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const query = optionalText(args.query, 300);
  if (!query) {
    return { success: false, error: "Provide a non-empty search query." };
  }

  const limit = clampLimit(args.limit, 8, 15);
  const categoryFilter = optionalText(args.category, 100);
  const categoryWhere = categoryFilter
    ? {
        category: {
          is: {
            OR: [
              { name: { equals: categoryFilter, mode: "insensitive" as const } },
              { slug: { equals: categoryFilter, mode: "insensitive" as const } },
            ],
          },
        },
      }
    : {};

  const [hybridHits, pageMatchIds, directDocs] = await Promise.all([
    hybridSearch(query, limit * 2, ["document", "memory"]).catch(() => []),
    findArchiveDocumentsByPage(query, ["family"], false).catch(() => []),
    prisma.document.findMany({
      where: {
        deletedAt: null,
        accessScope: "family",
        ...categoryWhere,
        OR: [
          { title: { contains: query, mode: "insensitive" } },
          { aiSummary: { contains: query, mode: "insensitive" } },
          { aiExtractedText: { contains: query, mode: "insensitive" } },
          { tags: { contains: query, mode: "insensitive" } },
          { description: { contains: query, mode: "insensitive" } },
        ],
      },
      include: { category: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      take: limit,
    }),
  ]);

  const directIds = new Set(directDocs.map((doc) => doc.id));
  const extraDocIds = Array.from(
    new Set([
      ...hybridHits.filter((hit) => hit.sourceType === "document").map((hit) => hit.sourceId),
      ...pageMatchIds,
    ])
  ).filter((id) => !directIds.has(id));

  const extraDocs = extraDocIds.length
    ? await prisma.document.findMany({
        where: {
          id: { in: extraDocIds },
          deletedAt: null,
          accessScope: "family",
          ...categoryWhere,
        },
        include: { category: { select: { name: true } } },
        take: limit,
      })
    : [];

  const mergedDocs = [...directDocs];
  for (const doc of extraDocs) {
    if (!directIds.has(doc.id)) {
      directIds.add(doc.id);
      mergedDocs.push(doc);
    }
  }

  const now = new Date();
  const memoryHitIds = Array.from(
    new Set(hybridHits.filter((hit) => hit.sourceType === "memory").map((hit) => hit.sourceId))
  ).slice(0, limit);

  const memories = await prisma.jarvisMemory.findMany({
    where: {
      status: "active",
      accessScope: "family",
      AND: [
        { OR: [{ validFrom: null }, { validFrom: { lte: now } }] },
        { OR: [{ validUntil: null }, { validUntil: { gte: now } }] },
      ],
      OR: [
        ...(memoryHitIds.length ? [{ id: { in: memoryHitIds } }] : []),
        { topic: { contains: query, mode: "insensitive" } },
        { content: { contains: query, mode: "insensitive" } },
        { subject: { contains: query, mode: "insensitive" } },
        { location: { contains: query, mode: "insensitive" } },
      ],
    },
    orderBy: [{ importance: "desc" }, { updatedAt: "desc" }],
    take: Math.min(limit, 8),
    select: {
      id: true,
      topic: true,
      type: true,
      location: true,
      source: true,
      content: true,
    },
  });

  return {
    success: true,
    query,
    documents: mergedDocs.slice(0, limit).map((doc) => ({
      id: doc.id,
      title: doc.title,
      category: doc.category?.name ?? "Needs Review",
      createdAt: doc.createdAt.toISOString().slice(0, 10),
      uploadedBy: doc.uploadedBy,
      url: `/documents/${doc.id}`,
      summary: doc.aiSummary?.slice(0, 500) ?? doc.description?.slice(0, 300) ?? null,
    })),
    memories: memories.map((memory) => ({
      id: memory.id,
      topic: memory.topic,
      type: memory.type,
      location: memory.location,
      source: memory.source,
      content: memory.content.slice(0, 800),
    })),
  };
}

async function runReadDocument(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const documentId = optionalText(args.documentId, 120);
  if (!documentId) {
    return { found: false, error: "documentId is required." };
  }

  const doc = await prisma.document.findUnique({
    where: { id: documentId },
    include: { category: { select: { name: true } } },
  });

  if (!doc || doc.deletedAt || doc.accessScope !== "family") {
    return { found: false, error: "Document not found in the family archive." };
  }

  const requestedPage = Number.isInteger(Number(args.page)) && Number(args.page) > 0
    ? Number(args.page)
    : null;

  let pageResult: Record<string, unknown> = {};
  if (doc.archivePageJobId) {
    if (requestedPage !== null) {
      const page = await prisma.archivePage.findUnique({
        where: { jobId_number: { jobId: doc.archivePageJobId, number: requestedPage } },
        select: { number: true, text: true, summary: true, years: true, needsReview: true },
      });
      pageResult = page
        ? {
            page: {
              number: page.number,
              summary: page.summary,
              years: page.years,
              needsReview: page.needsReview,
              text: page.text.slice(0, 10000),
            },
          }
        : { pageError: `Page ${requestedPage} was not found for this document.` };
    } else {
      const pages = await prisma.archivePage.findMany({
        where: { documentId: doc.id, jobId: doc.archivePageJobId },
        orderBy: { number: "asc" },
        take: 20,
        select: { number: true, summary: true, years: true, needsReview: true },
      });
      if (pages.length > 0) {
        pageResult = { pages };
      }
    }
  }

  const extracted = doc.aiExtractedText ?? null;
  const maxChars = 12000;

  return {
    found: true,
    document: {
      id: doc.id,
      title: doc.title,
      url: `/documents/${doc.id}`,
      readUrl: `/documents/${doc.id}/read`,
      category: doc.category?.name ?? "Needs Review",
      fileName: doc.fileName,
      fileType: doc.fileType,
      uploadedBy: doc.uploadedBy,
      createdAt: doc.createdAt.toISOString().slice(0, 10),
      description: doc.description,
      summary: doc.aiSummary,
      extractedText: extracted ? extracted.slice(0, maxChars) : null,
      truncated: Boolean(extracted && extracted.length > maxChars),
      tags: doc.tags,
    },
    ...pageResult,
  };
}

async function runLookupPropertyRecords(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const kind = args.kind;
  const query = optionalText(args.query, 200);
  const year = optionalYear(args.year);
  const limit = clampLimit(args.limit, 12, 25);

  switch (kind) {
    case "assets": {
      const assets = await prisma.asset.findMany({
        where: {
          status: "active",
          ...(query
            ? {
                OR: [
                  { name: { contains: query, mode: "insensitive" } },
                  { category: { contains: query, mode: "insensitive" } },
                  { location: { contains: query, mode: "insensitive" } },
                  { make: { contains: query, mode: "insensitive" } },
                  { model: { contains: query, mode: "insensitive" } },
                  { notes: { contains: query, mode: "insensitive" } },
                ],
              }
            : {}),
        },
        include: { _count: { select: { records: true, documents: true } } },
        orderBy: { name: "asc" },
        take: limit,
      });
      return {
        success: true,
        kind: "assets",
        url: "/maintenance",
        items: assets.map((asset) => ({
          id: asset.id,
          name: asset.name,
          category: asset.category,
          location: asset.location,
          make: asset.make,
          model: asset.model,
          serial: asset.serial,
          installedYear: asset.installedYear,
          notes: asset.notes,
          maintenanceCount: asset._count.records,
          documentCount: asset._count.documents,
        })),
      };
    }

    case "maintenance": {
      const records = await prisma.maintenanceRecord.findMany({
        where: {
          ...(year
            ? {
                performedAt: {
                  gte: new Date(`${year}-01-01T00:00:00.000Z`),
                  lt: new Date(`${year + 1}-01-01T00:00:00.000Z`),
                },
              }
            : {}),
          ...(query
            ? {
                OR: [
                  { title: { contains: query, mode: "insensitive" } },
                  { description: { contains: query, mode: "insensitive" } },
                  { category: { contains: query, mode: "insensitive" } },
                  { performedBy: { contains: query, mode: "insensitive" } },
                ],
              }
            : {}),
        },
        include: { asset: { select: { name: true } } },
        orderBy: { performedAt: "desc" },
        take: limit,
      });
      return {
        success: true,
        kind: "maintenance",
        url: "/maintenance",
        items: records.map((record) => ({
          id: record.id,
          title: record.title,
          category: record.category,
          performedAt: record.performedAt.toISOString().slice(0, 10),
          nextDueAt: record.nextDueAt ? record.nextDueAt.toISOString().slice(0, 10) : null,
          performedBy: record.performedBy,
          cost: record.cost,
          assetName: record.asset?.name ?? null,
          description: record.description?.slice(0, 400) ?? null,
        })),
      };
    }

    case "expenses": {
      const rows = await prisma.expense.findMany({
        where: {
          ...(year ? { fiscalYear: year } : {}),
          ...(query
            ? {
                OR: [
                  { description: { contains: query, mode: "insensitive" } },
                  { vendor: { contains: query, mode: "insensitive" } },
                  { category: { contains: query, mode: "insensitive" } },
                  { paidBy: { contains: query, mode: "insensitive" } },
                  { notes: { contains: query, mode: "insensitive" } },
                ],
              }
            : {}),
        },
        orderBy: { date: "desc" },
      });
      return {
        success: true,
        kind: "expenses",
        url: "/expenses",
        summary: summarizeExpenseLedger(rows),
        items: rows.slice(0, limit).map((row) => ({
          id: row.id,
          date: row.date.toISOString().slice(0, 10),
          amount: row.amount,
          description: row.description,
          category: row.category,
          type: row.type,
          paidBy: row.paidBy,
          vendor: row.vendor,
          fiscalYear: row.fiscalYear,
        })),
      };
    }

    case "family": {
      const members = await prisma.familyMember.findMany({
        where: query
          ? {
              OR: [
                { name: { contains: query, mode: "insensitive" } },
                { displayName: { contains: query, mode: "insensitive" } },
                { branch: { contains: query, mode: "insensitive" } },
                { boardRole: { contains: query, mode: "insensitive" } },
              ],
            }
          : undefined,
        orderBy: [{ branch: "asc" }, { name: "asc" }],
        take: limit,
        select: {
          id: true,
          name: true,
          displayName: true,
          branch: true,
          boardRole: true,
          isBoardMember: true,
          email: true,
          phone: true,
          birthday: true,
          isMinor: true,
          deceased: true,
        },
      });
      return {
        success: true,
        kind: "family",
        url: "/family",
        items: members.map((member) => ({
          id: member.id,
          name: member.isMinor ? member.displayName || member.name.split(" ")[0] : member.name,
          displayName: member.displayName,
          branch: member.branch,
          boardRole: member.boardRole,
          isBoardMember: member.isBoardMember,
          isMinor: member.isMinor,
          deceased: member.deceased,
          email: member.isMinor ? null : member.email,
          phone: member.isMinor ? null : member.phone,
          birthday: member.isMinor ? null : member.birthday,
        })),
      };
    }

    default:
      return { success: false, error: "Unsupported property record kind." };
  }
}

async function runLookupVisits(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let fromDate: Date;
  let toDate: Date | null = null;
  try {
    const rawFrom = optionalText(args.from, 20);
    fromDate = rawFrom ? parseStayDate(rawFrom) : parseStayDate(propertyToday());
    const rawTo = optionalText(args.to, 20);
    if (rawTo) toDate = parseStayDate(rawTo);
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Invalid date filter.",
    };
  }

  const guestName = optionalText(args.guestName, 120);
  const roomName = optionalText(args.roomName, 120);

  const [stays, rooms] = await Promise.all([
    prisma.stay.findMany({
      where: {
        deletedAt: null,
        checkOut: { gte: fromDate },
        ...(toDate ? { checkIn: { lte: toDate } } : {}),
        ...(guestName ? { guestName: { contains: guestName, mode: "insensitive" } } : {}),
        ...(roomName ? { room: { name: { contains: roomName, mode: "insensitive" } } } : {}),
      },
      include: { room: { select: { name: true } } },
      orderBy: { checkIn: "asc" },
      take: 30,
    }),
    prisma.room.findMany({
      orderBy: { sortOrder: "asc" },
      select: {
        name: true,
        type: true,
        minCapacity: true,
        maxCapacity: true,
        hasCrib: true,
      },
    }),
  ]);

  return {
    success: true,
    url: "/calendar",
    roomsUrl: "/stays",
    stays: stays.map((stay) => ({
      id: stay.id,
      guestName: stay.guestName,
      roomName: stay.room?.name ?? "Unassigned",
      checkIn: stay.checkIn.toISOString().slice(0, 10),
      checkOut: stay.checkOut.toISOString().slice(0, 10),
      status: stay.status,
      notes: stay.notes,
    })),
    rooms,
  };
}

export async function executeBuckyReadTool(
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  switch (name) {
    case "search_archive":
      return runSearchArchive(args);
    case "read_document":
      return runReadDocument(args);
    case "lookup_property_records":
      return runLookupPropertyRecords(args);
    case "lookup_visits":
      return runLookupVisits(args);
    default:
      return { success: false, error: `Unknown read tool: ${name}` };
  }
}
