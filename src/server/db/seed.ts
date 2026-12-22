import { signUp } from "../auth/accounts";
import { addMember, createOrganization, type Actor } from "../organizations";
import { addNote, assignWorkOrder, changeStatus, createWorkOrder } from "../work-orders";
import type { WorkOrderInput } from "@/domain/input";
import type { Database } from "./database";

/** Printed in the README. Not a secret, so it must never reach a real server. */
export const DEMO_PASSWORD = "workdesk-demo-only";

/** The demo accounts have a public password, so a wrong DATABASE_URL would open a door. */
export function assertSeedable(url: string, { production, allowRemote }: { production: boolean; allowRemote: boolean }) {
  if (production) throw new Error("Refusing to create demo accounts in production.");
  const { hostname } = new URL(url);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname) && !allowRemote) {
    throw new Error(
      `Refusing to create demo accounts with a public password on ${hostname}. ` +
        "If that is a throwaway server, add --allow-remote.",
    );
  }
}

/**
 * Made-up companies and people. It goes through the same services as the app,
 * as the same confined role: the seed has no special access either.
 *
 * Sam belongs to both organizations, with a different role in each.
 */
export async function seed(db: Database): Promise<void> {
  const [olivia, marcus, tessa, sam, priya] = await Promise.all([
    person("Olivia Hart", "olivia@example.com"),
    person("Marcus Bell", "marcus@example.com"),
    person("Tessa Quinn", "tessa@example.com"),
    person("Sam Rivera", "sam@example.com"),
    person("Priya Nair", "priya@example.com"),
  ]);

  const lakeside = await organization("Lakeside Heating & Air", olivia);
  await addMember(db, lakeside, { email: "marcus@example.com", role: "manager" });
  await addMember(db, lakeside, { email: "tessa@example.com", role: "technician" });
  await addMember(db, lakeside, { email: "sam@example.com", role: "technician" });
  const asMarcus = { ...lakeside, userId: marcus };
  const asTessa = { ...lakeside, userId: tessa };
  const asSam = { ...lakeside, userId: sam };

  const filter = await order(asMarcus, {
    title: "Replace rooftop unit filters",
    location: "Riverside Dental, roof access via stair B",
    assigneeId: tessa,
    dueOn: day(-3),
  });
  await changeStatus(db, asTessa, filter, "in_progress");
  await addNote(db, asTessa, filter, "Two of six filters are a different size. Checking the van.");

  const thermostat = await order(asMarcus, {
    title: "Thermostat reads 5 degrees high",
    location: "Maple Street Library, reading room",
    priority: "low",
    assigneeId: sam,
  });
  await changeStatus(db, asSam, thermostat, "in_progress");
  await changeStatus(db, asSam, thermostat, "done");
  await addNote(db, asSam, thermostat, "Recalibrated and checked against a second meter.");

  await order(asMarcus, {
    title: "No heat on second floor",
    description: "Tenant reports cold air from all vents since this morning. Boiler room key is at reception.",
    location: "Harbor Point Offices, suite 210",
    priority: "urgent",
    dueOn: day(0),
  });

  const compressor = await order(lakeside, {
    title: "Compressor rattles on start",
    location: "Corner Bakery, back kitchen",
    dueOn: day(5),
  });
  await assignWorkOrder(db, asMarcus, compressor, tessa);
  await changeStatus(db, asTessa, compressor, "in_progress");
  await changeStatus(db, asTessa, compressor, "on_hold");
  await addNote(db, asTessa, compressor, "Waiting for a mounting bracket. Supplier says Thursday.");

  await order(asMarcus, {
    title: "Spring maintenance visit",
    location: "Greenfield School, gym",
    priority: "low",
    assigneeId: sam,
    dueOn: day(21),
  });

  const brightwater = await organization("Brightwater Plumbing", priya);
  await addMember(db, brightwater, { email: "sam@example.com", role: "manager" });
  await order(brightwater, {
    title: "Slow drain in unit 4",
    location: "Alder Court Apartments",
    assigneeId: sam,
    dueOn: day(2),
  });
  await order({ ...brightwater, userId: sam }, {
    title: "Quote for water heater swap",
    location: "Pine Ridge Community Center",
  });

  async function person(displayName: string, email: string): Promise<string> {
    return (await signUp(db, { displayName, email, password: DEMO_PASSWORD }, undefined)).userId;
  }
  async function organization(name: string, userId: string): Promise<Actor> {
    return { userId, orgId: await createOrganization(db, userId, name) };
  }
  function order(actor: Actor, input: Partial<WorkOrderInput> & { title: string }): Promise<string> {
    return createWorkOrder(db, actor, {
      description: "",
      location: "",
      priority: "normal",
      dueOn: null,
      assigneeId: null,
      ...input,
    });
  }
}

/** A date relative to today, so the demo always has something due. */
function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}
