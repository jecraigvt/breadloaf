import Link from "next/link";
import { Header } from "@/components/layout/header";

const ICLOUD_ALBUM = "https://www.icloud.com/sharedalbum/#B2X5nhQSTTixIx";

interface Destination {
  name: string;
  sub: string;
  href: string;
  external?: boolean;
}

const RECORD_DESTINATIONS: Destination[] = [
  { name: "Archive", sub: "Find the family’s documents", href: "/documents" },
  { name: "Add Documents", sub: "Scan, upload, or link a file", href: "/upload" },
  { name: "History of the Hill", sub: "The family’s vision and the records of its beginnings", href: "/history" },
  { name: "Maintenance", sub: "Property work and history", href: "/maintenance" },
  { name: "Expense Ledger", sub: "Recorded spending and who paid", href: "/expenses" },
  { name: "Corporation Accounts", sub: "Utilities and access", href: "/accounts" },
  { name: "Catalogue by Voice", sub: "Record boxes and objects item by item", href: "/narrate" },
  { name: "Bucky’s tasks", sub: "Follow background work and results", href: "/bucky/jobs" },
  { name: "Family", sub: "The family tree and directory", href: "/family" },
  { name: "Family Access", sub: "Remembered devices and approved emails", href: "/access" },
];

const VISIT_AND_HOUSE_DESTINATIONS: Destination[] = [
  { name: "Calendar", sub: "See who’s coming and when", href: "/calendar" },
  { name: "Rooms", sub: "Find your place to stay", href: "/stays" },
  { name: "Emergency", sub: "Call 911 and find the property address", href: "/emergency" },
  { name: "Shopping List", sub: "What to bring for the next visit", href: "/grocery" },
  { name: "Checklists", sub: "Opening, closing, and previous seasons", href: "/checklists" },
  { name: "Dinners", sub: "Who's cooking tonight", href: "/dinners" },
  { name: "Bulletin Board", sub: "Family notes", href: "/bulletin" },
  { name: "Local Guide", sub: "Swims, hikes, and restaurants", href: "/guide" },
  { name: "Weather", sub: "Forecast on the hill", href: "/weather" },
  { name: "Family Album", sub: "Family photographs on iCloud", href: ICLOUD_ALBUM, external: true },
];

function DestinationList({ items }: { items: Destination[] }) {
  return (
    <div className="index-list fg-directory-list">
      {items.map((destination, index) => {
        const content = (
          <>
            <div className="no">{String(index + 1).padStart(2, "0")}</div>
            <div>
              <div className="name">{destination.name}</div>
              <div className="sub">{destination.sub}</div>
            </div>
            <div aria-hidden>→</div>
          </>
        );
        return destination.external ? (
          <a key={destination.name} className="index-row" href={destination.href} target="_blank" rel="noopener noreferrer">
            {content}
          </a>
        ) : (
          <Link key={destination.name} className="index-row" href={destination.href}>
            {content}
          </Link>
        );
      })}
    </div>
  );
}

export default function MorePage() {
  const total = RECORD_DESTINATIONS.length + VISIT_AND_HOUSE_DESTINATIONS.length;
  return (
    <div className="fade-in">
      <Header title="All Tools" subtitle="Every corner of the hill, still within reach." />
      <div className="fg-directory space-y-8">
        <section aria-labelledby="dir-record">
          <p id="dir-record" className="eyebrow mb-4">Property Record &amp; Governance / {RECORD_DESTINATIONS.length} destinations</p>
          <DestinationList items={RECORD_DESTINATIONS} />
        </section>
        <section aria-labelledby="dir-visits">
          <p id="dir-visits" className="eyebrow mb-4">Visits &amp; Cabin Tools / {VISIT_AND_HOUSE_DESTINATIONS.length} of {total} destinations</p>
          <DestinationList items={VISIT_AND_HOUSE_DESTINATIONS} />
        </section>
      </div>
    </div>
  );
}
