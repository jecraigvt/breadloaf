import assert from "node:assert/strict";
import test from "node:test";
import { prisma } from "./prisma";
import { executeBuckyReadTool } from "./bucky-read-tools";

test("read_document hides vault, board, and deleted records and exposes family documents", async () => {
  const oldDocFindUnique = prisma.document.findUnique;
  const oldPageFindMany = prisma.archivePage.findMany;

  try {
    (prisma.document as unknown as { findUnique: unknown }).findUnique = async ({ where }: { where: { id: string } }) => {
      if (where.id === "doc-vault") return { id: "doc-vault", accessScope: "vault", deletedAt: null };
      if (where.id === "doc-board") return { id: "doc-board", accessScope: "board", deletedAt: null };
      if (where.id === "doc-deleted") return { id: "doc-deleted", accessScope: "family", deletedAt: new Date() };
      if (where.id === "doc-family") {
        return {
          id: "doc-family",
          title: "1964 Ripton Deed",
          accessScope: "family",
          deletedAt: null,
          fileName: "deed.pdf",
          fileType: "application/pdf",
          uploadedBy: "Tom Craig",
          createdAt: new Date("2026-08-01T00:00:00Z"),
          description: "Warranty deed",
          aiSummary: "Conveyance of 15.082 acres",
          aiExtractedText: "Recorded in Book 16, page 370.",
          tags: "[\"deed\"]",
          archivePageJobId: "job-1",
          category: { name: "Legal & Deeds" },
        };
      }
      return null;
    };
    (prisma.archivePage as unknown as { findMany: unknown }).findMany = async () => [
      { number: 1, summary: "Page 1 deed summary", years: [1964], needsReview: false },
    ];

    assert.equal((await executeBuckyReadTool("read_document", { documentId: "doc-vault" })).found, false);
    assert.equal((await executeBuckyReadTool("read_document", { documentId: "doc-board" })).found, false);
    assert.equal((await executeBuckyReadTool("read_document", { documentId: "doc-deleted" })).found, false);

    const familyResult = await executeBuckyReadTool("read_document", { documentId: "doc-family" });
    assert.equal(familyResult.found, true);
    assert.deepEqual(
      (familyResult.document as { url: string; readUrl: string; category: string }).url,
      "/documents/doc-family"
    );
    assert.equal(
      (familyResult.document as { extractedText: string }).extractedText,
      "Recorded in Book 16, page 370."
    );
    assert.equal((familyResult.pages as Array<{ number: number }>)[0].number, 1);
  } finally {
    prisma.document.findUnique = oldDocFindUnique;
    prisma.archivePage.findMany = oldPageFindMany;
  }
});

test("lookup_property_records summarizes expenses in integer cents and redacts minor contact details", async () => {
  const oldExpenseFindMany = prisma.expense.findMany;
  const oldFamilyFindMany = prisma.familyMember.findMany;

  try {
    (prisma.expense as unknown as { findMany: unknown }).findMany = async () => [
      {
        id: "exp-1",
        date: new Date("2026-07-10T00:00:00Z"),
        amount: 125.5,
        description: "Propane fill",
        category: "utilities",
        type: "operating",
        paidBy: "Shared",
        vendor: "Champlain Valley",
        fiscalYear: 2026,
      },
      {
        id: "exp-2",
        date: new Date("2026-08-01T00:00:00Z"),
        amount: 200,
        description: "Pump seal",
        category: "maintenance",
        type: "operating",
        paidBy: "Tom",
        vendor: null,
        fiscalYear: 2026,
      },
    ];
    (prisma.familyMember as unknown as { findMany: unknown }).findMany = async () => [
      {
        id: "m-adult",
        name: "Tom Craig",
        displayName: "Tom",
        branch: "Tom",
        boardRole: "President",
        isBoardMember: true,
        email: "tom@example.com",
        phone: "555-0100",
        birthday: "1960-01-01",
        isMinor: false,
        deceased: false,
      },
      {
        id: "m-minor",
        name: "Riley Craig",
        displayName: "Riley",
        branch: "Sandy",
        boardRole: null,
        isBoardMember: false,
        email: "kid@example.com",
        phone: "555-0199",
        birthday: "2015-05-05",
        isMinor: true,
        deceased: false,
      },
    ];

    const expenseResult = await executeBuckyReadTool("lookup_property_records", {
      kind: "expenses",
      year: 2026,
    });
    assert.equal(expenseResult.success, true);
    assert.equal((expenseResult.summary as { total: number }).total, 325.5);

    const familyResult = await executeBuckyReadTool("lookup_property_records", {
      kind: "family",
    });
    const items = familyResult.items as Array<{ id: string; name: string; email: string | null; phone: string | null; birthday: string | null }>;
    assert.equal(items[0].email, "tom@example.com");
    assert.equal(items[1].name, "Riley");
    assert.equal(items[1].email, null);
    assert.equal(items[1].phone, null);
    assert.equal(items[1].birthday, null);
  } finally {
    prisma.expense.findMany = oldExpenseFindMany;
    prisma.familyMember.findMany = oldFamilyFindMany;
  }
});

test("lookup_visits rejects malformed dates and returns stays and rooms", async () => {
  const oldStayFindMany = prisma.stay.findMany;
  const oldRoomFindMany = prisma.room.findMany;

  try {
    (prisma.stay as unknown as { findMany: unknown }).findMany = async () => [
      {
        id: "stay-1",
        guestName: "Jim Craig",
        room: { name: "Jim Craig Bedroom" },
        checkIn: new Date("2026-07-04T00:00:00Z"),
        checkOut: new Date("2026-07-08T00:00:00Z"),
        status: "confirmed",
        notes: null,
      },
    ];
    (prisma.room as unknown as { findMany: unknown }).findMany = async () => [
      { name: "Jim Craig Bedroom", type: "bedroom", minCapacity: 1, maxCapacity: 2, hasCrib: false },
    ];

    const bad = await executeBuckyReadTool("lookup_visits", { from: "not-a-date" });
    assert.equal(bad.success, false);

    const good = await executeBuckyReadTool("lookup_visits", { from: "2026-07-01", to: "2026-07-31" });
    assert.equal(good.success, true);
    assert.equal((good.stays as Array<{ guestName: string }>)[0].guestName, "Jim Craig");
    assert.equal((good.rooms as Array<{ name: string }>)[0].name, "Jim Craig Bedroom");
  } finally {
    prisma.stay.findMany = oldStayFindMany;
    prisma.room.findMany = oldRoomFindMany;
  }
});

test("search_archive rejects blank queries and enforces family accessScope", async () => {
  const oldDocFindMany = prisma.document.findMany;
  const oldMemoryFindMany = prisma.jarvisMemory.findMany;
  let capturedAccessScope: unknown = null;

  try {
    (prisma.document as unknown as { findMany: unknown }).findMany = async (args: { where: { accessScope: string } }) => {
      capturedAccessScope = args.where.accessScope;
      return [
        {
          id: "doc-1",
          title: "Roof Replacement Bid",
          createdAt: new Date("2026-06-01T00:00:00Z"),
          uploadedBy: "Jim Craig",
          aiSummary: "Standing seam metal roof quote",
          description: null,
          category: { name: "Maintenance" },
        },
      ];
    };
    (prisma.jarvisMemory as unknown as { findMany: unknown }).findMany = async () => [];

    const empty = await executeBuckyReadTool("search_archive", { query: "   " });
    assert.equal(empty.success, false);

    const res = await executeBuckyReadTool("search_archive", { query: "roof" });
    assert.equal(res.success, true);
    assert.equal(capturedAccessScope, "family");
    assert.equal((res.documents as Array<{ url: string }>)[0].url, "/documents/doc-1");
  } finally {
    prisma.document.findMany = oldDocFindMany;
    prisma.jarvisMemory.findMany = oldMemoryFindMany;
  }
});
