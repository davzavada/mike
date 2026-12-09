// Rows for the deadline and court-case tests. Dates are counted from today,
// because the lists word them relative to it.

import type { CourtCase, CourtCaseEvent, Deadline } from "@/app/components/shared/types";
import { localDay } from "@/app/lib/deadlineUrgency";

export function dayFromNow(days: number): string {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return localDay(date);
}

export function deadline(overrides: Partial<Deadline> = {}): Deadline {
    return {
        id: "dl1",
        project_id: "p1",
        project_name: "Novák v. Stavby",
        folder_id: null,
        folder_name: null,
        kind: "deadline",
        title: "Odvolání",
        due_on: dayFromNow(2),
        due_time: null,
        note: null,
        completed_at: null,
        court_case_id: null,
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
        can_edit: true,
        ...overrides,
    };
}

export function courtEvent(overrides: Partial<CourtCaseEvent> = {}): CourtCaseEvent {
    return {
        key: "ZAHAJ_RIZ:1",
        code: "ZAHAJ_RIZ",
        label: "Zahájení řízení",
        order: 1,
        date: "2024-06-22",
        cancelled: false,
        seen_at: "2026-12-01T05:00:00Z",
        is_new: false,
        ...overrides,
    };
}

export function courtCase(overrides: Partial<CourtCase> = {}): CourtCase {
    return {
        id: "cc1",
        project_id: "p1",
        project_name: "Novák v. Stavby",
        folder_id: null,
        folder_name: null,
        parent_case_id: null,
        court_code: "OSJIMBV",
        court_name: "Okresní soud v Břeclavi",
        case_number: "16 C 220/2020",
        state: "Nevyřízená věc",
        state_since: "2024-06-22",
        subject: "Zaplacení 1 250 000 Kč",
        url: "https://infosoud.gov.cz/rizeni/1",
        events: [courtEvent()],
        new_count: 0,
        next_hearing: null,
        legal_force_on: null,
        source_valid_at: "2026-12-09T05:12:00Z",
        last_checked_at: "2026-12-09T05:12:00Z",
        last_changed_at: "2026-12-01T05:12:00Z",
        last_error: null,
        created_at: "2026-11-01T10:00:00Z",
        can_edit: true,
        ...overrides,
    };
}
