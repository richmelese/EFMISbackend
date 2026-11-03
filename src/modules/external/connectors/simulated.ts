import * as crypto from "crypto";
import {
  AtiConnector,
  AtiLookup,
  AtiQuery,
  FaydaConnector,
  FaydaLookup,
  FaydaRecord,
  LandLookup,
  NRLAIS_FORMAT,
  NrlaisConnector,
} from "./types";

/**
 * Simulated national registries, used until the real API addresses are configured (MoA decision 6). Answers are
 * deterministic, so a demo or a test gets the same result every time. Besides a whole-service outage switch
 * (FAYDA_ / NRLAIS_ / ATI_SIMULATE_OUTAGE), these inputs give a fixed answer:
 *
 *   Fayda ID ending 0000            not found
 *   Fayda ID ending 5030            Fayda unavailable
 *   Fayda ID ending 9999            partial record (no date of birth, gender or national ID number)
 *   Fayda ID ending 7777            ATI: registered in another kebele
 *   Fayda ID ending 5555            ATI: registered in the kebele being registered in (pre-fills, links)
 *   Fayda ID ending 5031            ATI unavailable
 *   land certificate not NRLAIS-RR-WW-NNNNN-YYYY   not found in NRLAIS
 *   land certificate serial 50300   NRLAIS unavailable
 *
 * Every other well-formed ID is found, with a name derived from the ID. The seeded demo farmers have their own
 * records so that their Fayda data matches what was registered, and a few extra demo IDs have fixed people too.
 */

const hash = (s: string) => crypto.createHash("sha256").update(s).digest();
const pick = <T>(h: Buffer, arr: T[], i: number) => arr[h[i] % arr.length];

/** The seeded demo farmers as Fayda knows them (same values as database/seeds/data/efmis-data.ts). */
const KNOWN_CITIZENS: Record<string, Partial<FaydaRecord>> = {
  "FAN-9482-1049-3821": {
    firstName: "Girma",
    middleName: "Wolde",
    lastName: "Aragaw",
    gender: "Male",
    nationalIdNumber: "NID-ET-09281744",
    regionOfOrigin: "Oromia",
  },
  "FAN-8371-9201-4412": {
    firstName: "Almaz",
    middleName: "Hailu",
    lastName: "Mengesha",
    gender: "Female",
    nationalIdNumber: "NID-ET-04817293",
    regionOfOrigin: "Amhara",
  },
  "FAN-3829-1920-5541": {
    firstName: "Chala",
    middleName: "Gemechu",
    lastName: "Roba",
    gender: "Male",
    nationalIdNumber: "NID-ET-05829104",
    regionOfOrigin: "Oromia",
  },
  "FAN-1092-8472-9102": {
    firstName: "Ayelech",
    middleName: "Markos",
    lastName: "Tadesse",
    gender: "Female",
    nationalIdNumber: "NID-ET-08392811",
    regionOfOrigin: "Sidama",
  },
  "FAN-1234-5678-1111": {
    firstName: "Tesfaye",
    middleName: "Bekele",
    lastName: "Negash",
    gender: "Male",
    dateOfBirth: "1984-03-12",
    nationalIdNumber: "NID-ET-12345678",
    regionOfOrigin: "Oromia",
  },
  "FAN-1234-5678-1112": {
    firstName: "Mulu",
    middleName: "Alemayehu",
    lastName: "Gebre",
    gender: "Female",
    dateOfBirth: "1990-07-25",
    nationalIdNumber: "NID-ET-12345679",
    regionOfOrigin: "Amhara",
  },
};

export function simulatedCitizen(faydaId: string): FaydaRecord {
  const h = hash(faydaId);
  const year = 1960 + (h[4] % 40);
  const record: FaydaRecord = {
    faydaId,
    firstName: pick(
      h,
      [
        "Abebe",
        "Tsehay",
        "Lemma",
        "Hirut",
        "Gemechu",
        "Meseret",
        "Dawit",
        "Aster",
      ],
      0,
    ),
    middleName: pick(
      h,
      ["Kebede", "Bekele", "Tolosa", "Haile", "Ayana", "Girma"],
      1,
    ),
    lastName: pick(
      h,
      ["Tadesse", "Wolde", "Mengesha", "Alemu", "Roba", "Desta"],
      2,
    ),
    dateOfBirth: `${year}-${String(1 + (h[5] % 12)).padStart(2, "0")}-${String(1 + (h[6] % 28)).padStart(2, "0")}`,
    gender: h[3] % 2 ? "Male" : "Female",
    placeOfBirth: pick(
      h,
      ["Adama", "Bahir Dar", "Hawassa", "Mekelle", "Jimma", "Debre Markos"],
      7,
    ),
    regionOfOrigin: pick(h, ["Oromia", "Amhara", "Sidama", "Tigray"], 8),
    nationalIdNumber: `NID-ET-${String(h.readUInt32BE(9) % 1e8).padStart(8, "0")}`,
    fatherName: null,
    maritalStatus: pick(h, ["Married", "Single", "Widowed"], 13),
    photoAvailable: true,
    ...KNOWN_CITIZENS[faydaId],
  };
  record.fatherName = record.middleName;
  return record;
}

export class SimulatedFayda implements FaydaConnector {
  readonly source = "SIMULATED";
  constructor(private readonly outage: () => boolean) {}

  async lookup(faydaId: string): Promise<FaydaLookup> {
    if (this.outage() || /5030$/.test(faydaId))
      return { status: "UNAVAILABLE", reason: "SIMULATED_OUTAGE" };
    if (/0000$/.test(faydaId)) return { status: "NOT_FOUND" };
    const record = simulatedCitizen(faydaId);
    if (/9999$/.test(faydaId))
      return {
        status: "FOUND",
        record: {
          ...record,
          dateOfBirth: null,
          gender: null,
          nationalIdNumber: null,
        },
      };
    return { status: "FOUND", record };
  }
}

export class SimulatedNrlais implements NrlaisConnector {
  readonly source = "SIMULATED";
  constructor(private readonly outage: () => boolean) {}

  async lookup(landCertNumber: string): Promise<LandLookup> {
    if (this.outage() || landCertNumber.split("-")[3] === "50300")
      return { status: "UNAVAILABLE", reason: "SIMULATED_OUTAGE" };
    if (!NRLAIS_FORMAT.test(landCertNumber)) return { status: "NOT_FOUND" };
    const h = hash(landCertNumber);
    return {
      status: "FOUND",
      certificate: {
        landCertNumber,
        registeredAreaHa: Math.round((0.5 + (h[0] % 60) / 10) * 100) / 100,
        holderName: null,
        holderFaydaId: null,
      },
    };
  }
}

export class SimulatedAti implements AtiConnector {
  readonly source = "SIMULATED";
  constructor(private readonly outage: () => boolean) {}

  async search(q: AtiQuery): Promise<AtiLookup> {
    const id = q.faydaId || "";
    if (this.outage() || /5031$/.test(id))
      return { status: "UNAVAILABLE", reason: "SIMULATED_OUTAGE" };
    const elsewhere = /7777$/.test(id);
    if (!elsewhere && !/5555$/.test(id)) return { status: "OK", matches: [] };
    const c = simulatedCitizen(id);
    const h = hash(id);
    return {
      status: "OK",
      matches: [
        {
          atiFarmerId: `ATI-${String(h.readUInt32BE(0) % 1e7).padStart(7, "0")}`,
          fullName: [c.firstName, c.middleName, c.lastName]
            .filter(Boolean)
            .join(" "),
          faydaId: id,
          phone: `09${String(h.readUInt32BE(4) % 1e8).padStart(8, "0")}`,
          region: elsewhere ? "Amhara Region" : null,
          woreda: elsewhere ? "Mecha Woreda (Merawi)" : null,
          kebele: elsewhere ? "Kurt Bahir" : null,
          kebeleId: elsewhere ? "KEB-11" : (q.kebeleId ?? null),
          status: "ACTIVE",
          registeredAt: "2025-03-14",
        },
      ],
    };
  }
}
