import assert from "node:assert/strict";
import test from "node:test";
import { buildRecentPropertyActivity } from "./recent-activity";

test("interleaves documents and maintenance newest-first with default labels and limit", () => {
  const items = buildRecentPropertyActivity(
    {
      documents: [
        {
          id: "d1",
          title: "Annual S-Corp Minutes",
          createdAt: new Date("2026-11-10T12:00:00Z"),
          uploadedBy: "Tom Craig",
          category: { name: "Meeting Minutes" },
        },
        {
          id: "d2",
          title: "Unfiled Water Test",
          createdAt: new Date("2026-11-01T12:00:00Z"),
          uploadedBy: null,
          category: null,
        },
      ],
      maintenance: [
        {
          id: "m1",
          title: "Chimney swept and inspected",
          category: "",
          performedAt: new Date("2026-11-12T12:00:00Z"),
          performedBy: "Sandy Craig",
        },
        {
          id: "m2",
          title: "Boiler annual service",
          category: "HVAC",
          performedAt: new Date("2026-11-05T12:00:00Z"),
          performedBy: null,
        },
      ],
    },
    3
  );

  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((item) => ({
      id: item.id,
      kind: item.kind,
      category: item.category,
      href: item.href,
    })),
    [
      { id: "maint-m1", kind: "maintenance", category: "Maintenance", href: "/maintenance" },
      { id: "doc-d1", kind: "document", category: "Meeting Minutes", href: "/documents/d1" },
      { id: "maint-m2", kind: "maintenance", category: "HVAC", href: "/maintenance" },
    ]
  );

  const fallbackItems = buildRecentPropertyActivity({
    documents: [
      {
        id: "d2",
        title: "Unfiled Water Test",
        createdAt: new Date("2026-11-01T12:00:00Z"),
        uploadedBy: null,
        category: null,
      },
    ],
    maintenance: [],
  });
  assert.equal(fallbackItems[0].category, "Archive");
});
