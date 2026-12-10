import { ArrowLeft, CalendarDays, Camera, CheckSquare, ChevronDown, ClipboardList, Download, FileSpreadsheet, History, Inbox, Lock, LogIn, Pause, Pencil, Play, Plus, Save, ScanLine, Send, Settings, Square, Trash2, Trophy, Users, XCircle } from "lucide-react";
import { printProtokoll, printStartordning, printLaguppställning } from "../lib/printProtokoll";
import { extractScoresFromImage, compressImage, scanProtokoll } from "../lib/scanProtokoll";
import type { RecognizedScore, ScanResult } from "../lib/scanProtokoll";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { isCompetitionOpen } from "../data/competitions";
import { useCompetitions } from "../contexts/CompetitionsContext";
import { submitPendingChange, loadRejectedAddIds, loadResolvedDeleteChanges } from "../lib/pendingChanges";
import { pushLiveResults, setPauseLiveResults, saveContestResult, clearLiveResults, fetchContestResults, type ContestResult } from "../lib/liveResults";
import LangSelect from "../components/LangSelect";
import { useLanguage } from "../lib/language";
import type { AgeCategory, ClassLevel, PlayerScore } from "../lib/scoring";
import { rankPlayers, rankTeams, titleToAgeCategory } from "../lib/scoring";
import { usePlayers } from "../contexts/PlayersContext";
import { checkClubPassword, ensureClubsExist, loginClub, setClubPassword, setClubUsername } from "../lib/auth";
import { setOnline, setOffline, startHeartbeat } from "../lib/presence";
import { supabase } from "../lib/supabase";

// ── Constants ────────────────────────────────────────────────────────────────

const CLUB_SESSION_KEY  = "hsc-club-session";
const ROSTERS_KEY       = "hsc-club-rosters";

// ── Types ────────────────────────────────────────────────────────────────────

interface ClubPlayer {
    id: string;
    name: string;
    club: string;
    classLevel: ClassLevel;
    ageCategory: AgeCategory;
    pendingDelete?: boolean;
}

interface RegEntry {
    id?: string;
    firstName: string;
    lastName: string;
    club: string;
    category: string;
    title: string;
    createdAt: string;
    competitionId?: string;
    pairWith?: string;
    teamId?: string;
}

function rowToRegEntry(row: Record<string, unknown>): RegEntry {
    return {
        id:            row.id as string,
        firstName:     (row.first_name  as string) ?? '',
        lastName:      (row.last_name   as string) ?? '',
        club:          (row.club        as string) ?? '',
        category:      (row.category    as string) ?? '',
        title:         (row.title       as string) ?? '',
        createdAt:     (row.created_at  as string) ?? new Date().toISOString(),
        competitionId: (row.competition_id as string | null) ?? undefined,
        pairWith:      (row.pair_with   as string | null) ?? undefined,
        teamId:        (row.team_id     as string | null) ?? undefined,
    };
}

function regEntryToRow(entry: Partial<RegEntry>): Record<string, unknown> {
    return {
        first_name:    entry.firstName,
        last_name:     entry.lastName,
        club:          entry.club,
        category:      entry.category,
        title:         entry.title     ?? null,
        competition_id: entry.competitionId ?? null,
        pair_with:     entry.pairWith  ?? null,
        team_id:       entry.teamId    ?? null,
    };
}

// ── Credentials — delegated to auth.ts ───────────────────────────────────────

// ── Roster storage ───────────────────────────────────────────────────────────

function loadClubRoster(clubName: string, basePlayers: PlayerScore[]): ClubPlayer[] {
    const fromBase = basePlayers
        .filter((p) => p.club.toLowerCase() === clubName.toLowerCase())
        .map((p) => ({ id: p.id, name: p.name, club: p.club, classLevel: p.classLevel, ageCategory: p.ageCategory }));
    try {
        const stored: Record<string, ClubPlayer[]> = JSON.parse(localStorage.getItem(ROSTERS_KEY) ?? "{}");
        if (stored[clubName]) {
            // Keep locally-added/edited players, but always merge in new players from the master list
            const storedIds = new Set(stored[clubName].map((p) => p.id));
            const newFromBase = fromBase.filter((p) => !storedIds.has(p.id));
            if (newFromBase.length === 0) return stored[clubName];
            const merged = [...stored[clubName], ...newFromBase];
            saveClubRoster(clubName, merged);
            return merged;
        }
    } catch { /* fall through */ }
    saveClubRoster(clubName, fromBase);
    return fromBase;
}

function saveClubRoster(clubName: string, roster: ClubPlayer[]) {
    try {
        const stored: Record<string, ClubPlayer[]> = JSON.parse(localStorage.getItem(ROSTERS_KEY) ?? "{}");
        stored[clubName] = roster;
        localStorage.setItem(ROSTERS_KEY, JSON.stringify(stored));
    } catch { /* empty */ }
}

function getSavedSession(): string | null {
    return sessionStorage.getItem(CLUB_SESSION_KEY);
}

function ageCatLabel(cat: AgeCategory, t: ReturnType<typeof useLanguage>["t"]): string {
    if (cat === "dam")    return t.reg_mrs;
    if (cat === "junior") return t.reg_junior;
    if (cat === "minior") return t.reg_minior;
    return t.reg_mr;
}

// ── Login screen ─────────────────────────────────────────────────────────────

function ClubLogin({ onLogin, knownClubs }: { onLogin: (clubName: string) => void; knownClubs: string[] }) {
    const { t, lang } = useLanguage();
    const [club,           setClub]           = useState("");
    const [password,       setPassword]       = useState("");
    const [error,          setError]          = useState<string | null>(null);
    const [loading,        setLoading]        = useState(false);
    const [reqOpen,        setReqOpen]        = useState(false);
    const [reqName,        setReqName]        = useState("");
    const [reqContact,     setReqContact]     = useState("");
    const [reqSending,     setReqSending]     = useState(false);
    const [reqSent,        setReqSent]        = useState(false);

    useEffect(() => {
        ensureClubsExist(knownClubs);
    }, [knownClubs]);

    async function handleSubmit(e: FormEvent) {
        e.preventDefault();
        if (!club) return;
        setLoading(true);
        const result = await loginClub(club, password);
        if (result.ok) {
            sessionStorage.setItem(CLUB_SESSION_KEY, result.clubId);
            onLogin(result.clubId);
        } else if (result.locked) {
            setError(lang === "sv"
                ? `Kontot är låst i ${result.minutesLeft} min på grund av för många misslyckade försök.`
                : `Account locked for ${result.minutesLeft} min due to too many failed attempts.`);
            setPassword("");
        } else {
            setError(lang === "sv"
                ? `Fel lösenord. ${result.attemptsLeft} försök kvar innan kontot låses.`
                : `Wrong password. ${result.attemptsLeft} attempt${result.attemptsLeft === 1 ? "" : "s"} left before lockout.`);
            setPassword("");
        }
        setLoading(false);
    }

    async function handleClubRequest(e: FormEvent) {
        e.preventDefault();
        if (!reqName.trim()) return;
        setReqSending(true);
        await submitPendingChange({
            change_type: "new_club",
            player_id:   `club-request-${Date.now()}`,
            player_name: reqName.trim(),
            club_name:   reqContact.trim() || lang === "sv" ? "Ej angiven" : "Not provided",
            old_data:    null,
            new_data:    null,
        });
        setReqSending(false);
        setReqSent(true);
    }

    return (
        <main className="public-page">
            <header className="site-header">
                <Link className="brand" to="/" aria-label="HSC home">
                    <span className="brand-mark">HSC</span>
                    <span>{t.brand_subtitle}</span>
                </Link>
                <a className="svhkf-logo-link" href="https://www.svhkf.se/" target="_blank" rel="noopener noreferrer">
                    <img className="svhkf-logo" src="/svhkf-logo.png" alt="Sv HKF" />
                </a>
                <LangSelect />
            </header>

            <div className="club-login-shell">
                <div className="club-login-card">
                    <div className="club-login-icon"><Lock size={28} /></div>
                    <p className="eyebrow">{t.club_eyebrow}</p>
                    <h1>{t.club_login_heading}</h1>
                    <p className="club-login-desc">{t.club_login_desc}</p>

                    <form className="club-login-form" onSubmit={handleSubmit}>
                        <label>
                            {lang === "sv" ? "Användarnamn" : "Username"}
                            <div className="club-login-field">
                                <Users size={16} aria-hidden="true" />
                                <input
                                    type="text"
                                    autoComplete="username"
                                    required
                                    value={club}
                                    placeholder="••••••••"
                                    onChange={(e) => { setClub(e.target.value); setError(null); }}
                                />
                            </div>
                        </label>
                        <label>
                            {t.club_login_pass}
                            <div className="club-login-field">
                                <Lock size={16} aria-hidden="true" />
                                <input type="password" autoComplete="current-password" required
                                    value={password} placeholder="••••••••"
                                    onChange={(e) => { setPassword(e.target.value); setError(null); }} />
                            </div>
                        </label>
                        {error && <p className="club-login-error">{error}</p>}
                        <button className="primary-action club-login-btn" type="submit" disabled={loading}>
                            <LogIn size={18} aria-hidden="true" />
                            {loading ? "…" : t.club_login_btn}
                        </button>
                    </form>

                    <Link className="back-link club-login-back" to="/">
                        <ArrowLeft size={15} aria-hidden="true" />
                        {t.club_back}
                    </Link>

                    <div className="club-request-section">
                        <button
                            type="button"
                            className="club-request-toggle"
                            onClick={() => { setReqOpen((v) => !v); setReqSent(false); setReqName(""); setReqContact(""); }}
                        >
                            {lang === "sv" ? "Registrera en ny klubb?" : "Register a new club?"}
                        </button>

                        {reqOpen && (
                            reqSent ? (
                                <p className="club-request-sent">
                                    {lang === "sv"
                                        ? "Förfrågan skickad! Admin granskar och sätter upp inloggning."
                                        : "Request sent! Admin will review and set up login."}
                                </p>
                            ) : (
                                <form className="club-request-form" onSubmit={handleClubRequest}>
                                    <label>
                                        {lang === "sv" ? "Klubbnamn" : "Club name"}
                                        <input
                                            required
                                            value={reqName}
                                            onChange={(e) => setReqName(e.target.value)}
                                            placeholder={lang === "sv" ? "t.ex. Linköping HSK" : "e.g. Linköping HSK"}
                                        />
                                    </label>
                                    <label>
                                        {lang === "sv" ? "Kontaktperson (valfritt)" : "Contact person (optional)"}
                                        <input
                                            value={reqContact}
                                            onChange={(e) => setReqContact(e.target.value)}
                                            placeholder={lang === "sv" ? "Namn eller e-post" : "Name or email"}
                                        />
                                    </label>
                                    <button className="primary-action" type="submit" disabled={reqSending}>
                                        {reqSending ? "…" : lang === "sv" ? "Skicka förfrågan" : "Send request"}
                                    </button>
                                </form>
                            )
                        )}
                    </div>
                </div>
            </div>
        </main>
    );
}

// ── Organizer match ───────────────────────────────────────────────────────────

function normClub(name: string) {
    return name.toLowerCase().replace(/\s+(hsk|hsc|if|fk)\s*$/i, "").trim();
}

function isOrganizerOf(competitionOrganizer: string, clubName: string): boolean {
    if (!competitionOrganizer) return false;
    const a = normClub(competitionOrganizer);
    const b = normClub(clubName);
    return a === b || a.includes(b) || b.includes(a);
}

// ── Pair / team types ─────────────────────────────────────────────────────────

const PAIR_CATS: string[] = ["mix-d", "dubbel", "mr-d", "mrs-d", "team-g", "lag"];

const DISCIPLINES: { id: string; sv: string; en: string }[] = [
    { id: "klass",           sv: "Klass",       en: "Class" },
    { id: "team",            sv: "Lag",          en: "Team" },
    { id: "individual-rank", sv: "Individuellt", en: "Individual" },
    { id: "mr",              sv: "Herr",         en: "Men" },
    { id: "mrs",             sv: "Dam",          en: "Women" },
    { id: "dubbel",          sv: "Dubbel",       en: "Doubles" },
    { id: "mrs-double",      sv: "Dam dubbel",   en: "Women's Doubles" },
    { id: "mr-double",       sv: "Herrdubbel",   en: "Men's Doubles" },
    { id: "mixed",           sv: "Mix",          en: "Mixed" },
    { id: "junior",          sv: "Junior",       en: "Junior" },
    { id: "minions",         sv: "Minior",       en: "Minior" },
];

// ── Incoming registrations ────────────────────────────────────────────────────

const TITLE_OPTIONS = ["mr", "mrs", "junior", "minior"] as const;

function IncomingRegistrations({ clubName }: { clubName: string }) {
    const { t, lang } = useLanguage();
    const { competitions: allComps } = useCompetitions();
    const myComps  = allComps.filter((c) => isOrganizerOf(c.organizer, clubName));

    const [allRegs, setAllRegs] = useState<RegEntry[]>([]);
    const [regsLoading, setRegsLoading] = useState(true);
    const [editIdx,       setEditIdx]       = useState<number | null>(null);
    const [editForm,      setEditForm]      = useState<RegEntry | null>(null);

    const [refreshing, setRefreshing] = useState(false);

    function fetchRegs(initial = false) {
        if (initial) setRegsLoading(true); else setRefreshing(true);
        supabase.from('registrations').select('*').order('created_at').then(({ data }) => {
            setAllRegs((data ?? []).map(rowToRegEntry));
            setRegsLoading(false);
            setRefreshing(false);
        });
    }

    useEffect(() => { fetchRegs(true); }, []);

    async function persistRegs(next: RegEntry[]) {
        const prevIds = new Set(allRegs.map((r) => r.id).filter(Boolean));
        const toInsert = next.filter((r) => !r.id);
        const toDelete = allRegs.filter((r) => r.id && !next.find((n) => n.id === r.id));
        const toUpdate = next.filter((r) => r.id && prevIds.has(r.id));

        await Promise.all([
            ...toInsert.map((r) => supabase.from('registrations').insert(regEntryToRow(r))),
            ...toDelete.map((r) => supabase.from('registrations').delete().eq('id', r.id!)),
            ...toUpdate.map((r) => supabase.from('registrations').update(regEntryToRow(r)).eq('id', r.id!)),
        ]);

        const { data } = await supabase.from('registrations').select('*').order('created_at');
        setAllRegs((data ?? []).map(rowToRegEntry));
    }

    function startEdit(globalIdx: number) {
        setEditIdx(globalIdx);
        setEditForm({ ...allRegs[globalIdx] });
    }

    function cancelEdit() { setEditIdx(null); setEditForm(null); }

    async function saveEdit() {
        if (editIdx === null || !editForm) return;
        await persistRegs(allRegs.map((r, i) => i === editIdx ? editForm : r));
        setEditIdx(null);
        setEditForm(null);
    }

    async function deleteReg(globalIdx: number) {
        if (!window.confirm(lang === "sv" ? "Ta bort anmälan?" : "Remove registration?")) return;
        await persistRegs(allRegs.filter((_, i) => i !== globalIdx));
    }

    function setField<K extends keyof RegEntry>(key: K, val: RegEntry[K]) {
        setEditForm((f) => f ? { ...f, [key]: val } : f);
    }

    async function deletePairGroup(cat: string, key: string, compId: string) {
        if (cat === "team-g") {
            persistRegs(allRegs.filter((r) => !(r.competitionId === compId && r.category === "team-g" && r.teamId === key)));
        } else {
            persistRegs(allRegs.filter((r) => {
                if (r.competitionId !== compId || r.category !== cat) return true;
                const rName = `${r.firstName} ${r.lastName}`.trim();
                return [rName, r.pairWith ?? ""].sort().join("|") !== key;
            }));
        }
    }

    if (regsLoading) return <p className="club-empty">…</p>;
    if (myComps.length === 0) {
        return <p className="club-empty">{t.club_incoming_none_comp}</p>;
    }

    return (
        <div className="club-incoming-section">
            <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "0.5rem" }}>
                <button
                    type="button"
                    className="secondary-action"
                    style={{ fontSize: "0.8rem", padding: "4px 10px" }}
                    disabled={refreshing}
                    onClick={() => fetchRegs(false)}
                >
                    {refreshing ? "…" : (lang === "sv" ? "Uppdatera" : "Refresh")}
                </button>
            </div>
            {myComps.map((comp) => {
                // Keep global indices so edits/deletes target the right entry
                const compRegs = allRegs
                    .map((r, i) => ({ r, i }))
                    .filter(({ r }) => r.competitionId === comp.id);

                const byClub = new Map<string, { r: RegEntry; i: number }[]>();
                for (const entry of compRegs) {
                    const key = entry.r.club || "—";
                    if (!byClub.has(key)) byClub.set(key, []);
                    byClub.get(key)!.push(entry);
                }
                const clubGroups = [...byClub.entries()].sort(([a], [b]) => a.localeCompare(b, "sv"));

                return (
                    <div key={comp.id} className="club-incoming-comp">
                        <div className="club-incoming-comp-header">
                            <div>
                                <strong>{comp.name}</strong>
                                <span>{comp.date}</span>
                            </div>
                            <span className="club-tab-count">{compRegs.filter(({ r }) => !PAIR_CATS.includes(r.category)).length} {t.club_incoming_count}</span>
                        </div>
                        {(() => {
                            if (compRegs.length === 0) return <p className="club-empty">{t.club_incoming_empty}</p>;

                            // ── Kategorisera ──────────────────────────────
                            const lagEntries     = compRegs.filter(({ r }) => r.category === "lag" || r.category === "team-g");
                            const mixEntries     = compRegs.filter(({ r }) => r.category === "mix-d");
                            const dubbelEntries  = compRegs.filter(({ r }) => r.category === "dubbel");
                            const indivEntries   = compRegs.filter(({ r }) => !["lag","team-g","mix-d","dubbel"].includes(r.category));

                            // Lag: group by teamId/name
                            const lagGroups: { key: string; label: string; members: { r: RegEntry; i: number }[] }[] = [];
                            const seenLag = new Set<string>();
                            for (const entry of lagEntries) {
                                const key = entry.r.teamId ?? `${entry.r.firstName}-${entry.r.lastName}`;
                                if (!seenLag.has(key)) {
                                    seenLag.add(key);
                                    const members = lagEntries.filter(({ r }) => (r.teamId ?? "") === (entry.r.teamId ?? ""));
                                    lagGroups.push({ key, label: entry.r.teamId ?? (lang === "sv" ? "Lag" : "Team"), members });
                                }
                            }

                            // Pairs: dedupe by sorted name pair
                            function buildPairs(entries: { r: RegEntry; i: number }[]) {
                                const seen = new Set<string>();
                                const pairs: { name1: string; name2: string; club1: string; club2: string; key: string }[] = [];
                                for (const { r } of entries) {
                                    const n1 = `${r.firstName} ${r.lastName}`.trim();
                                    const n2 = r.pairWith ?? "?";
                                    const k = [n1, n2].sort().join("|");
                                    if (!seen.has(k)) { seen.add(k); pairs.push({ name1: n1, name2: n2, club1: r.club, club2: "", key: k }); }
                                }
                                return pairs;
                            }
                            const mixPairGroups    = buildPairs(mixEntries);
                            const dubbelPairGroups = buildPairs(dubbelEntries);

                            // Individuell: group by class
                            const byClass = new Map<string, { r: RegEntry; i: number }[]>();
                            for (const entry of indivEntries) {
                                const k = entry.r.category;
                                if (!byClass.has(k)) byClass.set(k, []);
                                byClass.get(k)!.push(entry);
                            }
                            const classGroups = [...byClass.entries()].sort(([a], [b]) => a.localeCompare(b));

                            const catHeader = (label: string, count: number) => (
                                <div className="mix-incoming-title" style={{ marginTop: "1rem" }}>
                                    {label}
                                    <span className="club-tab-count">{count}</span>
                                </div>
                            );

                            const pairRow = (name1: string, name2: string, key: string, cat: string) => (
                                <div key={key} className="mix-incoming-pair-row">
                                    <span>{name1}</span>
                                    <span className="mix-pair-sep">+</span>
                                    <span>{name2}</span>
                                    <button type="button" className="reg-action-btn reg-action-delete"
                                        style={{ marginLeft: "auto" }}
                                        title={lang === "sv" ? "Ta bort par" : "Remove pair"}
                                        onClick={() => deletePairGroup(cat, key, comp.id)}>
                                        <Trash2 size={13} />
                                    </button>
                                </div>
                            );

                            return (
                                <div style={{ display: "flex", flexDirection: "column" }}>
                                    {/* ── Lag ── */}
                                    {lagGroups.length > 0 && (
                                        <>
                                            {catHeader(lang === "sv" ? "Lag" : "Teams", lagGroups.length)}
                                            {lagGroups.map(({ key, label, members }) => (
                                                <div key={key} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.6rem 0.75rem", marginBottom: "0.5rem" }}>
                                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.4rem" }}>
                                                        <strong>{label}</strong>
                                                        <button type="button" className="reg-action-btn reg-action-delete"
                                                            title={lang === "sv" ? "Ta bort lag" : "Remove team"}
                                                            onClick={() => {
                                                                const cat = members[0]?.r.category === "team-g" ? "team-g" : "lag";
                                                                if (cat === "team-g") deletePairGroup("team-g", key, comp.id);
                                                                else persistRegs(allRegs.filter((r) => !(r.competitionId === comp.id && r.category === "lag" && r.teamId === key)));
                                                            }}>
                                                            <Trash2 size={13} />
                                                        </button>
                                                    </div>
                                                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "0.2rem" }}>
                                                        {members.map(({ r, i: gi }, pos) => (
                                                            <li key={gi} style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.9rem" }}>
                                                                <span style={{ color: "var(--muted)", fontSize: "0.75rem", width: "1.1rem", flexShrink: 0, textAlign: "right" }}>{pos + 1}.</span>
                                                                <span>{r.firstName} {r.lastName}</span>
                                                                <span style={{ color: "var(--muted)", fontSize: "0.8rem" }}>{r.club}</span>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </div>
                                            ))}
                                        </>
                                    )}

                                    {/* ── Mix Dubbel ── */}
                                    {mixPairGroups.length > 0 && (
                                        <>
                                            {catHeader("Mix Dubbel", mixPairGroups.length)}
                                            {mixPairGroups.map(({ name1, name2, key }) => pairRow(name1, name2, key, "mix-d"))}
                                        </>
                                    )}

                                    {/* ── Dubbel ── */}
                                    {dubbelPairGroups.length > 0 && (
                                        <>
                                            {catHeader("Dubbel", dubbelPairGroups.length)}
                                            {dubbelPairGroups.map(({ name1, name2, key }) => pairRow(name1, name2, key, "dubbel"))}
                                        </>
                                    )}

                                    {/* ── Individuell ── */}
                                    {indivEntries.length > 0 && (
                                        <>
                                            {catHeader(lang === "sv" ? "Individuell" : "Individual", indivEntries.length)}
                                            {classGroups.map(([cls, entries]) => (
                                                <div key={cls} style={{ marginBottom: "0.75rem" }}>
                                                    <div style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--muted)", marginBottom: "0.25rem" }}>
                                                        {t.sc_class_prefix} {cls}
                                                    </div>
                                                    <ul className="club-incoming-player-list">
                                                        {entries.map(({ r, i: gi }) => (
                                                            <li key={gi}>
                                                                {editIdx === gi && editForm ? (
                                                                    <div className="reg-edit-form">
                                                                        <div className="reg-edit-row">
                                                                            <input type="text" value={editForm.firstName}
                                                                                onChange={(e) => setField("firstName", e.target.value)}
                                                                                placeholder={t.reg_first_name} />
                                                                            <input type="text" value={editForm.lastName}
                                                                                onChange={(e) => setField("lastName", e.target.value)}
                                                                                placeholder={t.reg_last_name} />
                                                                            <input type="text" value={editForm.club}
                                                                                onChange={(e) => setField("club", e.target.value)}
                                                                                placeholder={t.reg_club} />
                                                                            <select value={editForm.category}
                                                                                onChange={(e) => setField("category", e.target.value)}>
                                                                                {["1","2","3","4"].map((c) => (
                                                                                    <option key={c} value={c}>{t.sc_class_prefix} {c}</option>
                                                                                ))}
                                                                            </select>
                                                                            <select value={editForm.title}
                                                                                onChange={(e) => setField("title", e.target.value)}>
                                                                                <option value="">—</option>
                                                                                {TITLE_OPTIONS.map((v) => (
                                                                                    <option key={v} value={v}>{v}</option>
                                                                                ))}
                                                                            </select>
                                                                        </div>
                                                                        <div className="reg-edit-actions">
                                                                            <button className="primary-action score-button" type="button" onClick={saveEdit}>
                                                                                <Save size={14} /> {lang === "sv" ? "Spara" : "Save"}
                                                                            </button>
                                                                            <button className="secondary-action score-button" type="button" onClick={cancelEdit}>
                                                                                {lang === "sv" ? "Avbryt" : "Cancel"}
                                                                            </button>
                                                                        </div>
                                                                    </div>
                                                                ) : (
                                                                    <>
                                                                        <span className="club-incoming-player-name">{r.firstName} {r.lastName}</span>
                                                                        <span className="club-incoming-player-meta">{r.club}{r.title ? ` · ${r.title}` : ""}</span>
                                                                        <div className="reg-row-actions">
                                                                            <button type="button" className="reg-action-btn"
                                                                                title={lang === "sv" ? "Ändra" : "Edit"}
                                                                                onClick={() => startEdit(gi)}>
                                                                                <Pencil size={13} />
                                                                            </button>
                                                                            <button type="button" className="reg-action-btn reg-action-delete"
                                                                                title={lang === "sv" ? "Ta bort" : "Delete"}
                                                                                onClick={() => deleteReg(gi)}>
                                                                                <Trash2 size={13} />
                                                                            </button>
                                                                        </div>
                                                                    </>
                                                                )}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </div>
                                            ))}
                                        </>
                                    )}
                                </div>
                            );
                        })()}
                </div>
            );
        })}
    </div>
);
}

// ── Helpers: convert RegEntry → PlayerScore ───────────────────────────────────


function regToPlayerScore(r: RegEntry, idx: number): PlayerScore {
    return {
        id:          `reg-${idx}-${r.firstName}-${r.lastName}`,
        name:        `${r.firstName} ${r.lastName}`.trim(),
        club:        r.club,
        classLevel:  (Number(r.category) || 4) as ClassLevel,
        ageCategory: titleToAgeCategory(r.title),
        rounds:      Array(10).fill(0),
        bonusHits:   Array(10).fill(false),
        sevenMeters: 0,
    };
}

// ── Result display helpers ────────────────────────────────────────────────────

function OwnRankTable({ players, showClass = false }: { players: PlayerScore[]; showClass?: boolean }) {
    const { t } = useLanguage();
    const rankings = rankPlayers(players);
    if (rankings.length === 0) return <p className="results-empty-cat">{t.results_empty_heading}</p>;
    return (
        <div className="results-class-table">
            <table>
                <thead>
                    <tr>
                        <th>#</th><th>{t.results_col_player}</th><th>{t.results_col_club}</th>
                        {showClass && <th>{t.results_class_prefix}</th>}
                        <th>1</th><th>2</th><th>3</th><th>4</th><th>5</th>
                        <th className="results-subtotal">1–5</th>
                        <th>6</th><th>7</th><th>8</th><th>9</th><th>10</th>
                        <th className="results-subtotal">6–10</th>
                        <th className="results-subtotal">{t.results_col_total}</th>
                        <th className="results-subtotal">GP</th>
                    </tr>
                </thead>
                <tbody>
                    {rankings.map((p) => (
                        <tr key={p.id} className={p.rank <= 3 ? "top-rank" : undefined}>
                            <td className="rank-cell">{p.rank}</td>
                            <td>{p.name}</td>
                            <td>{p.club || "–"}</td>
                            {showClass && <td>{p.classLevel}</td>}
                            {p.rounds.slice(0, 5).map((r, i) => <td key={i}>{r || ""}</td>)}
                            <td className="results-subtotal">{p.firstHalf}</td>
                            {p.rounds.slice(5, 10).map((r, i) => <td key={i}>{r || ""}</td>)}
                            <td className="results-subtotal">{p.secondHalf}</td>
                            <td className="results-subtotal"><strong>{p.total}</strong></td>
                            <td className="results-subtotal">{p.rankingPoints}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function OwnClassBox({ classLevel, players, handle }: { classLevel: ClassLevel; players: PlayerScore[]; handle: React.ReactNode }) {
    const { t } = useLanguage();
    return (
        <section className="results-class-box">
            <div className="results-class-header">
                {handle}
                <h2>{t.results_class_prefix} {classLevel}</h2>
            </div>
            <OwnRankTable players={players} />
        </section>
    );
}

function OwnCategoryBox({ title, players, showClass, handle }: { title: string; players: PlayerScore[]; showClass?: boolean; handle: React.ReactNode }) {
    return (
        <section className="results-class-box">
            <div className="results-class-header">
                {handle}
                <h2>{title}</h2>
            </div>
            <OwnRankTable players={players} showClass={showClass} />
        </section>
    );
}

function OwnTeamBox({ players, assignments, handle }: { players: PlayerScore[]; assignments: { id: string; name: string; playerIds: string[] }[]; handle: React.ReactNode }) {
    const { t } = useLanguage();
    const teams = rankTeams(players, assignments);
    if (teams.length === 0) return null;
    return (
        <section className="results-class-box results-team-box">
            <div className="results-class-header">
                {handle}
                <h2>{t.results_team_heading}</h2>
            </div>
            <div className="results-class-table">
                <table>
                    <thead>
                        <tr>
                            <th>#</th><th>{t.results_col_teams_name}</th>
                            <th>1</th><th>2</th><th>3</th><th>4</th><th>5</th>
                            <th className="results-subtotal">1–5</th>
                            <th>6</th><th>7</th><th>8</th><th>9</th><th>10</th>
                            <th className="results-subtotal">6–10</th>
                            <th className="results-subtotal">{t.results_col_total}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {teams.map((team) => {
                            const rounds = Array.from({ length: 10 }, (_, i) =>
                                team.players.reduce((s, p) => s + (p.rounds[i] ?? 0), 0)
                            );
                            const firstHalf  = rounds.slice(0, 5).reduce((a, b) => a + b, 0);
                            const secondHalf = rounds.slice(5, 10).reduce((a, b) => a + b, 0);
                            return (
                                <tr key={team.id} className={team.rank <= 3 ? "top-rank" : undefined}>
                                    <td className="rank-cell">{team.rank}</td>
                                    <td><strong>{team.name}</strong></td>
                                    {rounds.slice(0, 5).map((r, i) => <td key={i}>{r || ""}</td>)}
                                    <td className="results-subtotal">{firstHalf || ""}</td>
                                    {rounds.slice(5, 10).map((r, i) => <td key={i}>{r || ""}</td>)}
                                    <td className="results-subtotal">{secondHalf || ""}</td>
                                    <td className="results-subtotal"><strong>{team.total}</strong></td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        </section>
    );
}

// ── Shared scoring constants (mirror ScoringPage) ────────────────────────────

const SCORE_PREFIX  = "hsc-scores-v3";
const LIVE_PREFIX   = "hsc-live-v1";
const TEAMS_PREFIX  = "hsc-teams-v1";
const LANES_PREFIX  = "hsc-lanes-v1";
const ACTIVE_KEY    = "hsc-active-v1";
const FLOW_PREFIX   = "hsc-flow-v1";
const TYPE_SEP      = "+";

import { contestTypeDefs, typeName } from "../lib/contestTypes";

function buildTypeId(ids: string[]) { return ids.join(TYPE_SEP); }
function parseTypeId(raw: string)   { return raw.split(TYPE_SEP).filter(Boolean); }

type OwnView = "pick" | "type" | "registration" | "lanes" | "teams" | "scoring";

// ── Pre-competition setup (disciplines + lock) ────────────────────────────────

function CompSetup({ clubName }: { clubName: string }) {
    const { lang } = useLanguage();
    const { competitions, refresh } = useCompetitions();
    const myComps = competitions.filter((c) => isOrganizerOf(c.organizer, clubName));

    const [localDiscs, setLocalDiscs] = useState<Record<string, string[]>>(() =>
        Object.fromEntries(myComps.map((c) => [c.id, c.disciplines ?? []]))
    );
    const [saving,     setSaving]     = useState<string | null>(null);
    const [requesting, setRequesting] = useState<string | null>(null);
    const [toggling,   setToggling]   = useState<string | null>(null);

    // Sync localDiscs when competitions reload
    useEffect(() => {
        setLocalDiscs((prev) => {
            const next = { ...prev };
            for (const c of myComps) {
                if (!(c.id in next)) next[c.id] = c.disciplines ?? [];
            }
            return next;
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [competitions]);

    async function handleSave(comp: { id: string; name: string }) {
        setSaving(comp.id);
        const discs = localDiscs[comp.id] ?? [];
        await supabase.from("competitions").update({
            disciplines:       discs.length > 0 ? discs : null,
            locked:            true,
            registration_open: true,
        }).eq("id", comp.id);
        await refresh();
        setSaving(null);
    }

    async function handleToggleOpen(comp: { id: string; registrationOpen: boolean }) {
        setToggling(comp.id);
        await supabase.from("competitions").update({ registration_open: !comp.registrationOpen }).eq("id", comp.id);
        await refresh();
        setToggling(null);
    }

    async function handleUnlockRequest(comp: { id: string; name: string }) {
        setRequesting(comp.id);
        await submitPendingChange({
            change_type: "unlock_request",
            player_id:   comp.id,
            player_name: comp.name,
            club_name:   clubName,
            old_data:    null,
            new_data:    null,
        });
        await supabase.from("competitions").update({ unlock_requested: true }).eq("id", comp.id);
        await refresh();
        setRequesting(null);
    }

    if (myComps.length === 0) return null;

    return (
        <div className="comp-setup-section">
            <p className="eyebrow" style={{ marginBottom: "0.75rem" }}>
                {lang === "sv" ? "Inför tävlingen" : "Pre-competition setup"}
            </p>
            <div className="comp-setup-list">
                {myComps.map((comp) => {
                    const discs    = localDiscs[comp.id] ?? [];
                    const isLocked = comp.locked ?? false;
                    const isWaiting = comp.unlockRequested ?? false;

                    return (
                        <div key={comp.id} className={`comp-setup-card ${isLocked ? "comp-setup-card--locked" : ""}`}>
                            <div className="comp-setup-card-header">
                                <strong>{comp.name}</strong>
                                <span className="comp-date" style={{ fontSize: "0.85rem" }}>
                                    <CalendarDays size={13} aria-hidden="true" />
                                    {comp.date}
                                </span>
                                {isLocked && (
                                    <span className="success-pill" style={{ marginLeft: "auto" }}>
                                        <Lock size={12} aria-hidden="true" style={{ marginRight: 4 }} />
                                        {lang === "sv" ? "Låst" : "Locked"}
                                    </span>
                                )}
                            </div>

                            {!isLocked && (
                                <>
                                    <p className="comp-setup-hint">
                                        {lang === "sv"
                                            ? "Kryssa i vilka grenar som ska ingå i tävlingen."
                                            : "Check which disciplines to include in the competition."}
                                    </p>
                                    <div className="comp-disciplines-grid" style={{ marginBottom: "0.75rem" }}>
                                        {DISCIPLINES.map((d) => {
                                            const on = discs.includes(d.id);
                                            return (
                                                <button
                                                    key={d.id}
                                                    type="button"
                                                    className={on ? "success-pill comp-pill-btn" : "comp-pill-btn comp-pill-closed"}
                                                    onClick={() => setLocalDiscs((prev) => ({
                                                        ...prev,
                                                        [comp.id]: on
                                                            ? discs.filter((x) => x !== d.id)
                                                            : [...discs, d.id],
                                                    }))}
                                                >
                                                    {lang === "sv" ? d.sv : d.en}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <button
                                        type="button"
                                        className="primary-action score-button"
                                        disabled={discs.length === 0 || saving === comp.id}
                                        onClick={() => handleSave(comp)}
                                    >
                                        <Save size={15} aria-hidden="true" />
                                        {saving === comp.id
                                            ? (lang === "sv" ? "Sparar…" : "Saving…")
                                            : (lang === "sv" ? "Spara & öppna för anmälningar" : "Save & open for registration")}
                                    </button>
                                </>
                            )}

                            {isLocked && !isWaiting && (
                                <div className="comp-setup-locked-row">
                                    <span className="comp-setup-discs">
                                        {comp.disciplines?.map((d) => {
                                            const def = DISCIPLINES.find((x) => x.id === d);
                                            return def ? (lang === "sv" ? def.sv : def.en) : d;
                                        }).join(", ") ?? "–"}
                                    </span>
                                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                                        <button
                                            type="button"
                                            className={comp.registrationOpen ? "secondary-action score-button" : "primary-action score-button"}
                                            style={{ fontSize: "0.8rem" }}
                                            disabled={toggling === comp.id}
                                            onClick={() => handleToggleOpen(comp)}
                                        >
                                            {toggling === comp.id
                                                ? "…"
                                                : comp.registrationOpen
                                                    ? (lang === "sv" ? "Stäng anmälningar" : "Close registration")
                                                    : (lang === "sv" ? "Öppna anmälningar" : "Open registration")}
                                        </button>
                                        <button
                                            type="button"
                                            className="secondary-action score-button"
                                            style={{ fontSize: "0.8rem" }}
                                            disabled={requesting === comp.id}
                                            onClick={() => handleUnlockRequest(comp)}
                                        >
                                            {lang === "sv" ? "Begär upplåsning" : "Request unlock"}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {isLocked && isWaiting && (
                                <p className="comp-setup-hint" style={{ color: "var(--muted)", fontStyle: "italic" }}>
                                    {lang === "sv" ? "Väntar på godkännande från admin…" : "Awaiting admin approval…"}
                                </p>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

// ── Club settings (password change) ──────────────────────────────────────────

function ClubSettings({ clubName }: { clubName: string }) {
    const { t, lang } = useLanguage();
    const [current,  setCurrent]  = useState("");
    const [next1,    setNext1]    = useState("");
    const [next2,    setNext2]    = useState("");
    const [status,   setStatus]   = useState<"idle" | "ok" | "wrongCurrent" | "mismatch">("idle");

    async function handleSave(e: React.FormEvent) {
        e.preventDefault();
        if (next1 !== next2) { setStatus("mismatch"); return; }
        if (!next1.trim()) return;
        const ok = await checkClubPassword(clubName, current);
        if (!ok) { setStatus("wrongCurrent"); return; }
        await setClubPassword(clubName, next1);
        setCurrent(""); setNext1(""); setNext2("");
        setStatus("ok");
    }

    const msg =
        status === "ok"          ? (lang === "sv" ? "Lösenordet uppdaterat!" : "Password updated!") :
        status === "wrongCurrent"? (lang === "sv" ? "Nuvarande lösenord stämmer inte." : "Current password is wrong.") :
        status === "mismatch"    ? (lang === "sv" ? "Nya lösenorden matchar inte." : "New passwords do not match.") : "";

    return (
        <div className="club-comp-section">
            <div className="club-section-header">
                <div>
                    <p className="eyebrow">{t.club_settings_eyebrow}</p>
                    <p style={{ margin: 0, fontSize: "0.9rem", color: "var(--muted)" }}>{t.club_settings_desc}</p>
                </div>
            </div>
            <section className="admin-panel" style={{ maxWidth: 420 }}>
                <div className="panel-title-row"><h2>{t.club_settings_pw_heading}</h2></div>
                <form className="club-login-form" onSubmit={handleSave}>
                    <label>
                        {t.club_settings_pw_current}
                        <div className="club-login-field">
                            <Lock size={16} aria-hidden="true" />
                            <input type="password" required value={current} placeholder="••••••••"
                                onChange={(e) => { setCurrent(e.target.value); setStatus("idle"); }} />
                        </div>
                    </label>
                    <label>
                        {t.club_settings_pw_new}
                        <div className="club-login-field">
                            <Lock size={16} aria-hidden="true" />
                            <input type="password" required value={next1} placeholder="••••••••"
                                onChange={(e) => { setNext1(e.target.value); setStatus("idle"); }} />
                        </div>
                    </label>
                    <label>
                        {t.club_settings_pw_confirm}
                        <div className="club-login-field">
                            <Lock size={16} aria-hidden="true" />
                            <input type="password" required value={next2} placeholder="••••••••"
                                onChange={(e) => { setNext2(e.target.value); setStatus("idle"); }} />
                        </div>
                    </label>
                    {msg && (
                        <p className={status === "ok" ? "form-message" : "club-login-error"}>{msg}</p>
                    )}
                    <button className="primary-action club-login-btn" type="submit"
                        disabled={!current || !next1 || !next2}>
                        <Save size={16} aria-hidden="true" />
                        {t.club_settings_pw_save}
                    </button>
                </form>
            </section>
        </div>
    );
}

// ── Club profile (contact info) ───────────────────────────────────────────────

function ClubProfileSettings({ clubName }: { clubName: string }) {
    const { lang } = useLanguage();
    const [form,    setForm]    = useState({ contact_name: "", email: "", phone: "", city: "" });
    const [username, setUsername] = useState("");
    const [loaded,  setLoaded]  = useState(false);
    const [saving,  setSaving]  = useState(false);
    const [status,  setStatus]  = useState<"idle" | "ok">("idle");

    useEffect(() => {
        Promise.all([
            supabase.from("club_profiles").select("*").eq("id", clubName).maybeSingle(),
            supabase.from("credentials").select("username").eq("id", clubName).eq("type", "club").maybeSingle(),
        ]).then(([{ data: profile }, { data: cred }]) => {
            setForm({
                contact_name: profile?.contact_name ?? "",
                email:        profile?.email        ?? "",
                phone:        profile?.phone        ?? "",
                city:         profile?.city         ?? "",
            });
            setUsername(cred?.username ?? "");
            setLoaded(true);
        });
    }, [clubName]);

    async function handleSave(e: React.FormEvent) {
        e.preventDefault();
        setSaving(true);
        await Promise.all([
            supabase.from("club_profiles").upsert(
                { id: clubName, ...form, updated_at: new Date().toISOString() },
                { onConflict: "id" }
            ),
            username.trim() ? setClubUsername(clubName, username) : Promise.resolve(),
        ]);
        setSaving(false);
        setStatus("ok");
        setTimeout(() => setStatus("idle"), 2500);
    }

    if (!loaded) return null;

    return (
        <section className="admin-panel" style={{ maxWidth: 420 }}>
            <div className="panel-title-row">
                <h2>{lang === "sv" ? "Klubbinformation" : "Club info"}</h2>
            </div>
            <form className="club-login-form" onSubmit={handleSave}>
                <label>
                    {lang === "sv" ? "Användarnamn för inloggning" : "Login username"}
                    <input type="text" value={username} placeholder="—"
                        onChange={(e) => { setUsername(e.target.value); setStatus("idle"); }} />
                </label>
                <label>
                    {lang === "sv" ? "Kontaktperson" : "Contact name"}
                    <input type="text" value={form.contact_name} placeholder="—"
                        onChange={(e) => { setForm((f) => ({ ...f, contact_name: e.target.value })); setStatus("idle"); }} />
                </label>
                <label>
                    {lang === "sv" ? "E-post" : "Email"}
                    <input type="email" value={form.email} placeholder="—"
                        onChange={(e) => { setForm((f) => ({ ...f, email: e.target.value })); setStatus("idle"); }} />
                </label>
                <label>
                    {lang === "sv" ? "Telefon" : "Phone"}
                    <input type="tel" value={form.phone} placeholder="—"
                        onChange={(e) => { setForm((f) => ({ ...f, phone: e.target.value })); setStatus("idle"); }} />
                </label>
                <label>
                    {lang === "sv" ? "Ort" : "City"}
                    <input type="text" value={form.city} placeholder="—"
                        onChange={(e) => { setForm((f) => ({ ...f, city: e.target.value })); setStatus("idle"); }} />
                </label>
                <button className="primary-action club-login-btn" type="submit" disabled={saving}>
                    <Save size={16} aria-hidden="true" />
                    {saving ? "…" : status === "ok" ? (lang === "sv" ? "Sparat!" : "Saved!") : (lang === "sv" ? "Spara" : "Save")}
                </button>
            </form>
        </section>
    );
}

// ── Club own competition (full setup flow) ────────────────────────────────────

function OwnCompetition({ clubName }: { clubName: string }) {
    const { t, lang } = useLanguage();
    const { competitions } = useCompetitions();
    const myComps = competitions.filter((c) => isOrganizerOf(c.organizer, clubName));

    const [allRegs, setAllRegs] = useState<RegEntry[]>([]);

    useEffect(() => {
        supabase.from('registrations').select('*').order('created_at').then(({ data }) => {
            setAllRegs((data ?? []).map(rowToRegEntry));
        });
    }, []);

    const [view,               setView]               = useState<OwnView>("pick");
    const [selectedCompId,     setSelectedCompId]     = useState<string | null>(null);
    const [typeIds,            setTypeIds]            = useState<string[]>([]);
    const [freshStart,         setFreshStart]         = useState(false);
    const [laneCount,          setLaneCount]          = useState(1);
    const [selectedPlayerIds,  setSelectedPlayerIds]  = useState<string[]>([]);
    const [players,            setPlayers]            = useState<PlayerScore[]>([]);
    const [laneAssignments,    setLaneAssignments]    = useState<Record<string, number>>({});
    const [activeLane,         setActiveLane]         = useState<number | null>(null);
    const [teamAssignments,    setTeamAssignments]    = useState<{ id: string; name: string; playerIds: string[] }[]>([]);
    const [activeTeamId,       setActiveTeamId]       = useState<string | null>(null);
    const [status,             setStatus]             = useState<"idle" | "saved" | "reset">("idle");
    const [isPaused,           setIsPaused]           = useState(false);
    const [showEndConfirm,     setShowEndConfirm]     = useState(false);
    const [pastResults,        setPastResults]        = useState<ContestResult[]>([]);
    const [viewingResult,      setViewingResult]      = useState<ContestResult | null>(null);
    const [laneScoreFilter,    setLaneScoreFilter]    = useState<number | "all">("all");
    const [classFilter,        setClassFilter]        = useState<ClassLevel | "all">("all");
    const [photoStep,          setPhotoStep]          = useState<"closed" | "upload" | "analyzing" | "review">("closed");
    const [photoHalf,          setPhotoHalf]          = useState<"first" | "second">("first");
    const [photoMatches,       setPhotoMatches]       = useState<(RecognizedScore & { matchedId: string | null })[]>([]);
    const [photoError,         setPhotoError]         = useState("");
    const [scanState,          setScanState]          = useState<"idle" | "loading" | "review">("idle");
    const [scanResult,         setScanResult]         = useState<ScanResult | null>(null);
    const [scanError,          setScanError]          = useState("");
    const scanFileRef = useRef<HTMLInputElement>(null);
    const [preCompOpen, setPreCompOpen] = useState(false);
    const preCompRef = useRef<HTMLDivElement>(null);
    const [printProtoOpen,  setPrintProtoOpen]  = useState(false);
    const [printProtoLanes,  setPrintProtoLanes]  = useState<number[]>([]);
    const [printProtoRounds, setPrintProtoRounds] = useState<number[]>([]);
    const [printedCombos,    setPrintedCombos]    = useState<Set<string>>(() => {
        try { return new Set(JSON.parse(localStorage.getItem(`hsc-printed-protos`) ?? "[]") as string[]); }
        catch { return new Set(); }
    });
    const [teamMenuOpen, setTeamMenuOpen] = useState(false);
    const teamMenuRef = useRef<HTMLDivElement>(null);
    const [csvStep,            setCsvStep]            = useState<"closed" | "review">("closed");
    const [csvMatches,         setCsvMatches]         = useState<{ csvName: string; round: number; score: number; matchedId: string | null }[]>([]);
    const [csvError,           setCsvError]           = useState("");
    const [addPlayerOpen,      setAddPlayerOpen]      = useState(false);
    const [addPlayerSearch,    setAddPlayerSearch]    = useState("");
    const [addPlayerLane,      setAddPlayerLane]      = useState<number>(1);
    const [addPlayerTab,       setAddPlayerTab]       = useState<"search" | "new">("search");
    const [newPlayerForm,      setNewPlayerForm]      = useState({ firstName: "", lastName: "", club: "", classLevel: 4 as ClassLevel, ageCategory: "herr" as AgeCategory });
    const [editPlayerId,       setEditPlayerId]       = useState<string | null>(null);
    const [editPlayerForm,     setEditPlayerForm]     = useState({ name: "", club: "", classLevel: 4 as ClassLevel, ageCategory: "herr" as AgeCategory });
    const [juniorMode,   setJuniorMode]   = useState<Record<string, "junior" | "class" | "both">>({});
    const [juniorGender, setJuniorGender] = useState<Record<string, "herr" | "dam">>({});

    const selectedComp = myComps.find((c) => c.id === selectedCompId) ?? null;
    const currentRunId = selectedCompId ? `${selectedCompId}__${buildTypeId(typeIds)}` : "";

    useEffect(() => {
        function handler(e: MouseEvent) {
            if (preCompRef.current && !preCompRef.current.contains(e.target as Node)) setPreCompOpen(false);
            if (teamMenuRef.current && !teamMenuRef.current.contains(e.target as Node)) setTeamMenuOpen(false);
        }
        document.addEventListener("mousedown", handler);
        return () => document.removeEventListener("mousedown", handler);
    }, []);

    // Auto-save flow state at every step so the user can resume after navigating away
    useEffect(() => {
        if (!selectedCompId || view === "pick") return;
        const flowKey = `${FLOW_PREFIX}-${selectedCompId}`;
        const state = { view, typeIds, laneCount, selectedPlayerIds, laneAssignments, teamAssignments };
        localStorage.setItem(flowKey, JSON.stringify(state));
    }, [view, selectedCompId, typeIds, laneCount, selectedPlayerIds, laneAssignments, teamAssignments]);

    useEffect(() => {
        fetchContestResults(clubName).then(setPastResults);
    }, [clubName]);

    // Pool: all players registered for the selected competition
    const compPlayers: PlayerScore[] = selectedCompId
        ? allRegs.filter((r) => r.competitionId === selectedCompId && !PAIR_CATS.includes(r.category)).map(regToPlayerScore)
        : [];

    // Clubs present in the pool
    const compClubs = [...new Set(compPlayers.map((p) => p.club || "—"))].sort((a, b) => a.localeCompare(b, "sv"));

    function goBack() {
        if (view === "type")              setView("pick");
        else if (view === "registration") setView("type");
        else if (view === "lanes")        setView("type");
        else if (view === "teams")        setView("type");
        else if (view === "scoring")      setView("pick");
    }

    async function pickComp(id: string) {
        localStorage.removeItem(`${FLOW_PREFIX}-${id}`);
        const comp = competitions.find((c) => c.id === id);
        const savedDisciplines = comp?.disciplines ?? [];
        setSelectedCompId(id);
        setTypeIds(savedDisciplines); setLaneCount(1); setSelectedPlayerIds([]);
        setPlayers([]); setLaneAssignments({}); setActiveLane(null);
        setTeamAssignments([]); setActiveTeamId(null); setStatus("idle");
        setFreshStart(true);
        if (comp?.locked && savedDisciplines.length > 0) {
            await proceedFromType(id, savedDisciplines);
        } else {
            setView("type");
        }
    }

    async function resumeContest(compId: string) {
        // Try to restore from flow state (any step)
        const flowRaw = localStorage.getItem(`${FLOW_PREFIX}-${compId}`);
        const flow: { view: OwnView; typeIds: string[]; laneCount: number; selectedPlayerIds: string[]; laneAssignments: Record<string, number>; teamAssignments: { id: string; name: string; playerIds: string[] }[] } | null = (() => {
            try { return flowRaw ? JSON.parse(flowRaw) : null; } catch { return null; }
        })();

        // Try to restore saved players from scoring session
        const runKey = Object.keys(localStorage).find((k) => k.startsWith(`${SCORE_PREFIX}-${compId}__`));
        const savedPlayers: PlayerScore[] = (() => {
            try { return runKey ? JSON.parse(localStorage.getItem(runKey) ?? "[]") : []; } catch { return []; }
        })();

        const restoredTypeIds = flow?.typeIds ?? (runKey ? parseTypeId(runKey.slice(`${SCORE_PREFIX}-`.length).split("__").slice(1).join("__")) : []);
        const runId = runKey ? runKey.slice(`${SCORE_PREFIX}-`.length) : `${compId}__${buildTypeId(restoredTypeIds)}`;

        const laneData: { count: number; assignments: Record<string, number> } | null = (() => {
            try { return JSON.parse(localStorage.getItem(`${LANES_PREFIX}-${runId}`) ?? "null"); } catch { return null; }
        })();
        const teamData: { id: string; name: string; playerIds: string[] }[] = (() => {
            try { return JSON.parse(localStorage.getItem(`${TEAMS_PREFIX}-${runId}`) ?? "[]"); } catch { return []; }
        })();

        setSelectedCompId(compId);
        setTypeIds(restoredTypeIds);
        setPlayers(savedPlayers);
        setLaneCount(flow?.laneCount ?? laneData?.count ?? 1);
        setLaneAssignments(flow?.laneAssignments ?? laneData?.assignments ?? {});
        setTeamAssignments(flow?.teamAssignments ?? teamData);
        setSelectedPlayerIds(flow?.selectedPlayerIds ?? savedPlayers.map((p) => p.id));
        setActiveLane(null); setActiveTeamId(null); setStatus("idle");
        setFreshStart(false);

        const savedView = flow?.view ?? "scoring";
        const comp = competitions.find((c) => c.id === compId);
        if (savedView === "type" && comp?.locked && restoredTypeIds.length > 0) {
            await proceedFromType(compId, restoredTypeIds);
        } else {
            setView(savedView);
        }
    }

    function bestPhotoMatch(name: string): string | null {
        const lower = name.toLowerCase().trim();
        let m = players.find((p) => p.name.toLowerCase() === lower);
        if (m) return m.id;
        m = players.find((p) => {
            const pl = p.name.toLowerCase();
            return pl.includes(lower) || lower.includes(pl);
        });
        return m?.id ?? null;
    }

    async function handlePhotoFile(file: File) {
        setPhotoStep("analyzing");
        setPhotoError("");
        try {
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result as string);
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const recognized = await extractScoresFromImage(dataUrl, players.map(p => ({ id: p.id, name: p.name })));
            setPhotoMatches(recognized.map((r) => ({ ...r, matchedId: bestPhotoMatch(r.name) })));
            setPhotoStep("review");
        } catch (e: unknown) {
            setPhotoError(e instanceof Error ? e.message : String(e));
            setPhotoStep("upload");
        }
    }

    function applyPhotoScores() {
        const offset = photoHalf === "first" ? 0 : 5;
        setPlayers((cur) =>
            cur.map((p) => {
                const match = photoMatches.find((m) => m.matchedId === p.id);
                if (!match) return p;
                const next = [...p.rounds];
                match.rounds.forEach((score, i) => { next[offset + i] = score; });
                const nextBonus = [...(p.bonusHits ?? Array(10).fill(false))];
                (match.bonusRounds ?? []).forEach((hit, i) => { nextBonus[offset + i] = hit; });
                return { ...p, rounds: next, bonusHits: nextBonus };
            })
        );
        setPhotoStep("closed");
        setStatus("idle");
    }

    async function handleScanFile(e: React.ChangeEvent<HTMLInputElement>) {
        const file = e.target.files?.[0];
        if (!file) return;
        e.target.value = "";
        setScanState("loading");
        setScanError("");
        try {
            const { base64, mediaType } = await compressImage(file);
            const result = await scanProtokoll(base64, mediaType, players.map(p => ({ id: p.id, name: p.name })));
            setScanResult(result);
            setScanState("review");
        } catch (err) {
            setScanError(err instanceof Error ? err.message : String(err));
            setScanState("idle");
        }
    }

    function applyScanResult() {
        if (!scanResult) return;
        const roundIdx = scanResult.omgang - 1;
        const updated = players.map((p) => {
            const row = scanResult.players.find((r) => r.matchad_id === p.id);
            if (!row) return p;
            const nextRounds = [...p.rounds];
            nextRounds[roundIdx] = row.beraknad_summa;
            const nextBonus = [...p.bonusHits];
            nextBonus[roundIdx] = row.kast.length > 0 && row.kast.every(k => k > 0);
            return { ...p, rounds: nextRounds, bonusHits: nextBonus };
        });
        setPlayers(updated);
        setScanState("idle");
        setScanResult(null);
        setStatus("saved");
        localStorage.setItem(`${SCORE_PREFIX}-${currentRunId}`, JSON.stringify(updated));
        localStorage.setItem(ACTIVE_KEY, JSON.stringify({ runId: currentRunId, contestName: selectedComp?.name, typeName: typeName(typeIds, lang) }));
        pushLiveResults(currentRunId, selectedComp?.name ?? currentRunId, typeName(typeIds, lang), updated, teamAssignments);
    }

    function downloadScanCsv() {
        if (!scanResult) return;
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, "0");
        const mm = String(now.getMinutes()).padStart(2, "0");
        const ss = String(now.getSeconds()).padStart(2, "0");
        const yyyy = now.getFullYear();
        const mo = String(now.getMonth() + 1).padStart(2, "0");
        const dd = String(now.getDate()).padStart(2, "0");
        const rows = [["Nr", "Omgång", "Bana", "Namn", "Summa"]];
        scanResult.players.forEach((r, i) => {
            rows.push([String(i + 1), String(scanResult.omgang), String(scanResult.bana), r.matchat_namn ?? r.namn, String(r.beraknad_summa)]);
        });
        const csv = "﻿" + rows.map(r => r.join(",")).join("\r\n");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        a.download = `Omgång_${scanResult.omgang}_${hh}-${mm}-${ss}_${yyyy}-${mo}-${dd}.csv`;
        a.click();
    }

    function handleCsvFile(file: File) {
        setCsvError("");
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const text = reader.result as string;
                const lines = text.trim().split(/\r?\n/);
                const header = lines[0].split(",").map((h) => h.trim());
                const iOmgang = header.findIndex((h) => h === "Omgång" || h === "Omgang");
                const iNamn   = header.findIndex((h) => h === "Namn");
                const iSumma  = header.findIndex((h) => h === "Summa");
                if (iOmgang === -1 || iNamn === -1 || iSumma === -1) {
                    setCsvError("Kunde inte hitta kolumnerna Omgång, Namn och Summa i filen.");
                    return;
                }
                const matches = lines.slice(1).flatMap((line) => {
                    const cols = line.split(",");
                    const round = parseInt(cols[iOmgang] ?? "", 10);
                    const name  = cols[iNamn]?.trim() ?? "";
                    const score = parseInt(cols[iSumma] ?? "", 10);
                    if (!name || isNaN(round) || isNaN(score)) return [];
                    return [{ csvName: name, round, score, matchedId: bestPhotoMatch(name) }];
                });
                if (matches.length === 0) { setCsvError("Inga giltiga rader hittades."); return; }
                setCsvMatches(matches);
                setCsvStep("review");
            } catch {
                setCsvError("Kunde inte läsa filen.");
            }
        };
        reader.readAsText(file, "utf-8");
    }

    function applyCsvScores() {
        setPlayers((cur) =>
            cur.map((p) => {
                const relevant = csvMatches.filter((m) => m.matchedId === p.id);
                if (relevant.length === 0) return p;
                const next = [...p.rounds];
                relevant.forEach((m) => { next[m.round - 1] = m.score; });
                return { ...p, rounds: next };
            })
        );
        setCsvStep("closed");
        setCsvMatches([]);
        setStatus("idle");
    }

    async function proceedFromType(overrideCompId?: string, overrideTypeIds?: string[]) {
        const compId = overrideCompId ?? selectedCompId;
        const tIds   = overrideTypeIds ?? typeIds;
        if (tIds.length === 0) return;

        // Fresh fetch — OwnCompetition.allRegs only loads once on mount and may be stale
        const { data: freshData } = await supabase
            .from('registrations')
            .select('*')
            .eq('competition_id', compId);
        const compRegs = (freshData ?? []).map(rowToRegEntry);

        // Deduplicate by name — individual (numeric category) takes priority over team/pair
        const PAIR_CATS_LOCAL = ["mix-d", "dubbel", "mr-d", "mrs-d", "team-g", "lag"];
        const playerMap = new Map<string, RegEntry>();
        for (const r of compRegs.filter((r) => !PAIR_CATS_LOCAL.includes(r.category))) {
            const key = `${r.firstName} ${r.lastName}`.trim().toLowerCase();
            if (!playerMap.has(key)) playerMap.set(key, r);
        }
        for (const r of compRegs.filter((r) => PAIR_CATS_LOCAL.includes(r.category))) {
            const key = `${r.firstName} ${r.lastName}`.trim().toLowerCase();
            if (!playerMap.has(key)) playerMap.set(key, r);
        }

        const chosen: PlayerScore[] = Array.from(playerMap.values()).map((r) => ({
            id:          r.id ?? `reg-${r.firstName}-${r.lastName}`,
            name:        `${r.firstName} ${r.lastName}`.trim(),
            club:        r.club,
            classLevel:  (Number(r.category) || 4) as import("../lib/scoring").ClassLevel,
            ageCategory: titleToAgeCategory(r.title),
            rounds:      Array(10).fill(0) as number[],
            bonusHits:   Array(10).fill(false) as boolean[],
            sevenMeters: 0,
        }));

        // Name → resolved id lookup so team/pair assignments reference the deduplicated player list
        const nameToId = new Map<string, string>(chosen.map((p) => [p.name.toLowerCase(), p.id]));
        function resolveId(r: RegEntry): string {
            const name = `${r.firstName} ${r.lastName}`.trim();
            return nameToId.get(name.toLowerCase()) ?? (r.id ?? `reg-${r.firstName}-${r.lastName}`);
        }

        // Pre-build team/pair assignments from registrations
        const preTeams: { id: string; name: string; playerIds: string[] }[] = [];

        // Lag (team-g / lag): group by teamId
        const lagByTeamId = new Map<string, RegEntry[]>();
        for (const r of compRegs.filter((r) => (r.category === "team-g" || r.category === "lag") && r.teamId)) {
            if (!lagByTeamId.has(r.teamId!)) lagByTeamId.set(r.teamId!, []);
            lagByTeamId.get(r.teamId!)!.push(r);
        }
        for (const [tid, members] of lagByTeamId) {
            preTeams.push({
                id:        tid,
                name:      tid || members[0].club || "Lag",
                playerIds: members.map(resolveId),
            });
        }

        // Par (dubbel/mix/mr-d/mrs-d): deduplicate by sorted name key
        const seenPairs = new Set<string>();
        for (const r of compRegs.filter((r) => PAIR_CATS_LOCAL.slice(0, 4).includes(r.category))) {
            const partner = compRegs.find((r2) => r2 !== r && r2.category === r.category && `${r2.firstName} ${r2.lastName}`.trim() === r.pairWith);
            const rName = `${r.firstName} ${r.lastName}`.trim();
            const pName = partner ? `${partner.firstName} ${partner.lastName}`.trim() : (r.pairWith ?? "");
            const key = [rName, pName].sort().join("|");
            if (seenPairs.has(key)) continue;
            seenPairs.add(key);
            const rId = resolveId(r);
            const pId = partner ? resolveId(partner) : `missing-${pName}`;
            preTeams.push({ id: `pair-${key}`, name: `${rName} / ${pName}`, playerIds: [rId, pId] });
        }

        const allIds = chosen.map((p) => p.id);
        setSelectedPlayerIds(allIds);
        const runId = `${compId}__${buildTypeId(tIds)}`;
        const compName = competitions.find((c) => c.id === compId)?.name ?? compId;
        localStorage.setItem(ACTIVE_KEY, JSON.stringify({ runId, contestName: compName, typeName: typeName(tIds, lang) }));
        localStorage.setItem(`${LIVE_PREFIX}-${runId}`, JSON.stringify(chosen));
        setPlayers(chosen);
        setTeamAssignments(preTeams);
        setLaneAssignments({}); setActiveLane(null); setActiveTeamId(null); setStatus("idle");
        if (laneCount > 1) setView("lanes");
        else if (preTeams.length > 0 || tIds.includes("team")) setView("teams");
        else setView("scoring");
    }

    function startContest() {
        const chosen: PlayerScore[] = [];
        for (const p of compPlayers.filter((p) => selectedPlayerIds.includes(p.id))) {
            const base = { ...p, rounds: Array(10).fill(0) as number[], bonusHits: Array(10).fill(false) as boolean[], sevenMeters: 0 };
            if (p.ageCategory === "junior") {
                const mode = juniorMode[p.id] ?? "junior";
                const gender = juniorGender[p.id] ?? "herr";
                if (mode === "junior") {
                    chosen.push(base);
                } else if (mode === "class") {
                    chosen.push({ ...base, ageCategory: gender });
                } else {
                    chosen.push({ ...base, ageCategory: "junior" });
                    chosen.push({ ...base, id: p.id + "-k", ageCategory: gender });
                }
            } else {
                chosen.push(base);
            }
        }
        const runId = `${selectedCompId}__${buildTypeId(typeIds)}`;
        localStorage.setItem(ACTIVE_KEY, JSON.stringify({ runId, contestName: selectedComp?.name, typeName: typeName(typeIds, lang) }));
        localStorage.setItem(`${LIVE_PREFIX}-${runId}`, JSON.stringify(chosen));
        setPlayers(chosen); setTeamAssignments([]); setActiveTeamId(null);
        setLaneAssignments({}); setActiveLane(null); setStatus("idle");
        if (laneCount > 1) setView("lanes");
        else if (typeIds.includes("team")) setView("teams");
        else setView("scoring");
    }

    function saveLanes(count: number, assignments: Record<string, number>) {
        localStorage.setItem(`${LANES_PREFIX}-${currentRunId}`, JSON.stringify({ count, assignments }));
    }

    function toggleLanePlayer(id: string) {
        if (!activeLane) return;
        setLaneAssignments((prev) => {
            const next = { ...prev };
            if (next[id] === activeLane) delete next[id]; else next[id] = activeLane;
            saveLanes(laneCount, next);
            return next;
        });
    }

    function proceedFromLanes() {
        saveLanes(laneCount, laneAssignments); setActiveLane(null);
        if (Object.keys(laneAssignments).length > 0) {
            // Sort players array so scoring view matches start-list order (grouped by lane)
            setPlayers((prev) => [...prev].sort((a, b) =>
                (laneAssignments[a.id] ?? 999) - (laneAssignments[b.id] ?? 999)
            ));
            // Re-sort each team's players by their lane assignment so throwing order = lane order
            setTeamAssignments((prev) => prev.map((team) => ({
                ...team,
                playerIds: [...team.playerIds].sort((a, b) =>
                    (laneAssignments[a] ?? 999) - (laneAssignments[b] ?? 999)
                ),
            })));
        }
        // Show teams step if type includes team OR if registrations pre-built teams
        if (typeIds.includes("team") || teamAssignments.length > 0) setView("teams"); else setView("scoring");
    }

    function saveTeams(assignments: typeof teamAssignments) {
        const complete = assignments.filter((t) => t.playerIds.length === 4);
        if (complete.length > 0) localStorage.setItem(`${TEAMS_PREFIX}-${currentRunId}`, JSON.stringify(complete));
        else localStorage.removeItem(`${TEAMS_PREFIX}-${currentRunId}`);
    }

    function addTeam() {
        const n = teamAssignments.length + 1;
        const id = `team-${Date.now()}`;
        const next = [...teamAssignments, { id, name: `${lang === "sv" ? "Lag" : "Team"} ${n}`, playerIds: [] }];
        setTeamAssignments(next); setActiveTeamId(id);
    }

    function updateTeamName(teamId: string, name: string) {
        setTeamAssignments((cur) => cur.map((tm) => tm.id === teamId ? { ...tm, name } : tm));
    }

    function togglePlayerInTeam(playerId: string) {
        if (!activeTeamId) return;
        setTeamAssignments((cur) => {
            const isMoving = cur.some((t) => t.id !== activeTeamId && t.playerIds.includes(playerId));
            // Remove from any OTHER team first (allows moving between teams)
            const withoutPlayer = cur.map((team) =>
                team.id === activeTeamId || !team.playerIds.includes(playerId)
                    ? team
                    : { ...team, playerIds: team.playerIds.filter((id) => id !== playerId) }
            );
            const next = withoutPlayer.map((team) => {
                if (team.id !== activeTeamId) return team;
                if (team.playerIds.includes(playerId)) return { ...team, playerIds: team.playerIds.filter((id) => id !== playerId) };
                // Allow adding even when full if we're moving from another team
                if (team.playerIds.length >= 4 && !isMoving) return team;
                let { name } = team;
                const newIds = [...team.playerIds, playerId];
                if (newIds.length === 1) {
                    const idx = cur.findIndex((t) => t.id === team.id);
                    const def = `${lang === "sv" ? "Lag" : "Team"} ${idx + 1}`;
                    if (name === def) {
                        const club = players.find((p) => p.id === playerId)?.club ?? "—";
                        const sib  = cur.filter((t) => t.id !== team.id && t.playerIds.length > 0 && (players.find((p) => p.id === t.playerIds[0])?.club ?? "—") === club).length;
                        name = sib === 0 ? club : `${club} ${sib + 1}`;
                    }
                }
                return { ...team, name, playerIds: newIds };
            });
            saveTeams(next);
            return next;
        });
    }

    function removeTeam(teamId: string) {
        const next = teamAssignments.filter((t) => t.id !== teamId);
        setTeamAssignments(next);
        if (activeTeamId === teamId) setActiveTeamId(next[next.length - 1]?.id ?? null);
        saveTeams(next);
    }

    function updateRound(id: string, idx: number, val: string) {
        const score = Math.max(0, Math.min(100, Number(val) || 0));
        setPlayers((cur) => {
            const next = cur.map((p) => p.id === id ? { ...p, rounds: p.rounds.map((r, i) => i === idx ? score : r) } : p);
            localStorage.setItem(`${LIVE_PREFIX}-${currentRunId}`, JSON.stringify(next));
            return next;
        });
        setStatus("idle");
    }

    async function saveFlow() {
        if (!selectedCompId || view === "pick") return;
        const state = { view, typeIds, laneCount, selectedPlayerIds, laneAssignments, teamAssignments };
        localStorage.setItem(`${FLOW_PREFIX}-${selectedCompId}`, JSON.stringify(state));
        if (typeIds.length > 0) {
            await supabase.from("competitions").update({ disciplines: typeIds }).eq("id", selectedCompId);
        }
        setStatus("saved");
    }

    function saveScores() {
        localStorage.setItem(`${SCORE_PREFIX}-${currentRunId}`, JSON.stringify(players));
        localStorage.setItem(ACTIVE_KEY, JSON.stringify({ runId: currentRunId, contestName: selectedComp?.name, typeName: typeName(typeIds, lang) }));
        setStatus("saved");
        pushLiveResults(currentRunId, selectedComp?.name ?? currentRunId, typeName(typeIds, lang), players, teamAssignments, isPaused);
    }

    async function togglePause() {
        const next = !isPaused;
        setIsPaused(next);
        await setPauseLiveResults(next);
    }

    async function endContest() {
        await saveContestResult(
            currentRunId,
            selectedComp?.name ?? currentRunId,
            typeName(typeIds, lang),
            clubName,
            players,
            teamAssignments,
        );
        await clearLiveResults();
        localStorage.removeItem(ACTIVE_KEY);
        setIsPaused(false);
        setShowEndConfirm(false);
        const updated = await fetchContestResults(clubName);
        setPastResults(updated);
        setView("pick");
    }

    function resetScores() {
        localStorage.removeItem(`${SCORE_PREFIX}-${currentRunId}`);
        localStorage.removeItem(`${LIVE_PREFIX}-${currentRunId}`);
        localStorage.removeItem(`${TEAMS_PREFIX}-${currentRunId}`);
        localStorage.removeItem(`${LANES_PREFIX}-${currentRunId}`);
        localStorage.removeItem(ACTIVE_KEY);
        setPlayers((cur) => cur.map((p) => ({ ...p, rounds: Array(10).fill(0), sevenMeters: 0 })));
        setStatus("reset");
    }

    const catLabel = (cat: AgeCategory) =>
        cat === "dam" ? t.reg_mrs : cat === "junior" ? t.reg_junior : cat === "minior" ? t.reg_minior : t.reg_mr;

    // ── No own competitions ──
    if (myComps.length === 0) {
        return (
            <div className="club-own-comp-section">
                <p className="club-empty">{t.club_own_none}</p>
            </div>
        );
    }

    // ── PICK COMPETITION ──
    if (view === "pick") {
        return (
            <div className="club-own-comp-section">
                <p className="club-comp-pick-label">{t.club_own_pick_comp}</p>
                <div className="club-comp-grid">
                    {myComps.map((c) => {
                        const d   = new Date(c.date + "T12:00:00");
                        const day = d.getDate();
                        const mon = d.toLocaleString("sv-SE", { month: "short" }).toUpperCase();
                        const year = d.getFullYear();
                        const regCount = allRegs.filter((r) => r.competitionId === c.id && !PAIR_CATS.includes(r.category)).length;
                        const hasSaved = Object.keys(localStorage).some((k) => k.startsWith(`${SCORE_PREFIX}-${c.id}__`)) || localStorage.getItem(`${FLOW_PREFIX}-${c.id}`) !== null;
                        const badge = (
                            <span className="club-comp-date-badge">
                                <span>{mon}</span>
                                <strong>{day}</strong>
                                <span>{year}</span>
                            </span>
                        );
                        const info = (
                            <span className="club-comp-info">
                                <strong>{c.name}</strong>
                                {c.location && <span>{c.location}</span>}
                                <span className="club-tab-count" style={{ marginTop: 4 }}>
                                    {regCount} {t.club_incoming_count}
                                </span>
                            </span>
                        );
                        if (hasSaved) {
                            return (
                                <div key={c.id} className="club-comp-card club-comp-card-resume">
                                    {badge}{info}
                                    <span className="club-comp-resume-actions">
                                        <button type="button" className="primary-action"
                                            onClick={() => resumeContest(c.id)}>
                                            {lang === "sv" ? "Fortsätt" : "Continue"}
                                        </button>
                                        <button type="button" className="secondary-action"
                                            onClick={() => pickComp(c.id)}>
                                            {lang === "sv" ? "Ny tävling" : "New contest"}
                                        </button>
                                    </span>
                                </div>
                            );
                        }
                        return (
                            <button key={c.id} type="button" className="club-comp-card"
                                onClick={() => pickComp(c.id)}>
                                {badge}{info}
                            </button>
                        );
                    })}
                </div>

                {pastResults.length > 0 && (
                    <div className="contest-history-section">
                        <h3 className="contest-history-heading">
                            <History size={16} aria-hidden="true" /> {lang === "sv" ? "Historik" : "History"}
                        </h3>
                        <div className="contest-history-list">
                            {pastResults.map((r) => (
                                <button key={r.id} type="button" className="contest-history-item"
                                    onClick={() => setViewingResult(r)}>
                                    <span className="contest-history-name">{r.contestName}</span>
                                    <span className="contest-history-meta">
                                        {r.typeName} · {new Date(r.completedAt).toLocaleDateString("sv-SE")}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {viewingResult && (
                    <div className="modal-overlay" onClick={() => setViewingResult(null)}>
                        <div className="modal-card" style={{ maxWidth: 680, width: "100%" }} onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
                                <div>
                                    <h2 style={{ margin: 0 }}>{viewingResult.contestName}</h2>
                                    <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "0.85rem" }}>
                                        {viewingResult.typeName} · {new Date(viewingResult.completedAt).toLocaleString("sv-SE")}
                                    </p>
                                </div>
                                <button className="secondary-action score-button" type="button" onClick={() => setViewingResult(null)}>
                                    {lang === "sv" ? "Stäng" : "Close"}
                                </button>
                            </div>
                            <div style={{ overflowY: "auto", maxHeight: "60vh" }}>
                                <table className="score-table" style={{ width: "100%" }}>
                                    <thead>
                                        <tr>
                                            <th>#</th>
                                            <th>{lang === "sv" ? "Namn" : "Name"}</th>
                                            <th>{lang === "sv" ? "Klubb" : "Club"}</th>
                                            <th>{lang === "sv" ? "Totalt" : "Total"}</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {[...viewingResult.players]
                                            .sort((a, b) => b.rounds.reduce((s, v) => s + v, 0) + b.sevenMeters - (a.rounds.reduce((s, v) => s + v, 0) + a.sevenMeters))
                                            .map((p, i) => {
                                                const total = p.rounds.reduce((s, v) => s + v, 0) + (p.sevenMeters ?? 0);
                                                return (
                                                    <tr key={p.id}>
                                                        <td>{i + 1}</td>
                                                        <td>{p.name}</td>
                                                        <td>{p.club}</td>
                                                        <td><strong>{total}</strong></td>
                                                    </tr>
                                                );
                                            })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // ── TYPE + LANES ──
    if (view === "type") {
        const disciplinesLocked = compPlayers.length > 0 && !freshStart;
        return (
            <div className="admin-page">
                <div className="admin-page-header">
                    <div>
                        <p className="eyebrow">{selectedComp?.name}</p>
                        <h1>{lang === "sv" ? "Välj grenar" : "Choose disciplines"}</h1>
                        <p>
                            {disciplinesLocked
                                ? (lang === "sv"
                                    ? "Grenar är låsta — det finns redan anmälda spelare."
                                    : "Disciplines are locked — players are already registered.")
                                : (lang === "sv"
                                    ? "Kryssa i de delar av tävlingen du vill ha med."
                                    : "Check the parts of the competition you want to include.")}
                        </p>
                    </div>
                    <button className="secondary-action roster-back-button" type="button" onClick={goBack}>
                        <ArrowLeft size={17} aria-hidden="true" /> {t.sc_back}
                    </button>
                </div>

                <section className="score-controls contest-registration-actions">
                    <span className="success-pill">
                        {disciplinesLocked && <Lock size={13} aria-hidden="true" style={{ marginRight: 4 }} />}
                        {typeIds.length} {t.sc_selected_suffix}
                    </span>
                    {!disciplinesLocked && <>
                        <button className="secondary-action score-button" type="button"
                            disabled={typeIds.length === 0} onClick={() => setTypeIds([])}>
                            {t.sc_clear}
                        </button>
                        <button className="secondary-action score-button" type="button" onClick={saveFlow}>
                            <Save size={15} aria-hidden="true" /> {status === "saved" ? (lang === "sv" ? "Sparat!" : "Saved!") : (lang === "sv" ? "Spara" : "Save")}
                        </button>
                    </>}
                    <button className="primary-action score-button" type="button"
                        disabled={typeIds.length === 0} onClick={() => proceedFromType()}>
                        {t.sc_continue}
                    </button>
                </section>

                <div className="lane-count-section">
                    <span className="lane-count-label">{t.sc_lanes_label}</span>
                    <div className="lane-count-picker">
                        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                            <button key={n} type="button"
                                className={laneCount === n ? "lane-count-btn active" : "lane-count-btn"}
                                onClick={() => setLaneCount(n)}>{n}</button>
                        ))}
                    </div>
                </div>

                <section className="contest-grid" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
                    {DISCIPLINES.map((d) => {
                        const on = typeIds.includes(d.id);
                        return (
                            <button key={d.id} type="button"
                                className={on ? "contest-card selected" : "contest-card"}
                                aria-pressed={on}
                                disabled={disciplinesLocked}
                                onClick={() => !disciplinesLocked && setTypeIds((cur) => on ? cur.filter((x) => x !== d.id) : [...cur, d.id])}>
                                <span className="contest-card-icon">
                                    {disciplinesLocked && on
                                        ? <Lock size={20} aria-hidden="true" />
                                        : on
                                            ? <CheckSquare size={20} aria-hidden="true" />
                                            : <Square size={20} aria-hidden="true" />}
                                </span>
                                <span>{lang === "sv" ? d.sv : d.en}</span>
                            </button>
                        );
                    })}
                </section>
            </div>
        );
    }

    // ── PLAYER REGISTRATION ──
    if (view === "registration") {
        return (
            <div className="admin-page">
                <div className="admin-page-header">
                    <div>
                        <p className="eyebrow">{selectedComp?.name}</p>
                        <h1>{t.sc_reg_eyebrow}</h1>
                        <p>
                            {lang === "sv"
                                ? `${typeName(typeIds, lang)}. Valda: ${selectedPlayerIds.length}`
                                : `${typeName(typeIds, lang)}. Selected: ${selectedPlayerIds.length}`}
                        </p>
                    </div>
                    <button className="secondary-action roster-back-button" type="button" onClick={goBack}>
                        <ArrowLeft size={17} aria-hidden="true" /> {t.sc_back}
                    </button>
                </div>

                <section className="score-controls contest-registration-actions">
                    <button className="secondary-action score-button" type="button"
                        onClick={() => setSelectedPlayerIds(compPlayers.map((p) => p.id))}>
                        {t.sc_select_all}
                    </button>
                    <button className="secondary-action score-button" type="button"
                        onClick={() => setSelectedPlayerIds([])}>
                        {t.sc_clear}
                    </button>
                    <button className="secondary-action score-button" type="button" onClick={saveFlow}>
                        <Save size={15} aria-hidden="true" /> {status === "saved" ? (lang === "sv" ? "Sparat!" : "Saved!") : (lang === "sv" ? "Spara" : "Save")}
                    </button>
                    <button className="primary-action score-button" type="button"
                        disabled={selectedPlayerIds.length === 0} onClick={startContest}>
                        {t.sc_start_registered}
                    </button>
                </section>

                {(() => {
                    const pairRegs = allRegs.filter((r) => r.competitionId === selectedCompId && PAIR_CATS.includes(r.category));
                    const hasAny = compPlayers.length > 0 || pairRegs.length > 0;
                    if (!hasAny) return <p className="club-empty">{t.club_own_no_regs}</p>;

                    // All clubs present in either individual or pair/team registrations
                    const allRegClubs = [...new Set([
                        ...compPlayers.map((p) => p.club || "—"),
                        ...pairRegs.map((r) => r.club || "—"),
                    ])].sort((a, b) => a.localeCompare(b, "sv"));

                    const chip = (label: string) => (
                        <span style={{ fontSize: "0.68rem", fontWeight: 700, padding: "1px 5px", borderRadius: 3, background: "var(--accent, #6366f1)", color: "#fff", opacity: 0.85 }}>
                            {label}
                        </span>
                    );

                    return allRegClubs.map((club) => {
                        const clubIndiv  = compPlayers.filter((p) => (p.club || "—") === club);
                        const clubPairs  = pairRegs.filter((r) => (r.club || "—") === club);

                        // Lag: group by teamId
                        const lagGroups = new Map<string, string[]>();
                        for (const r of clubPairs.filter((r) => r.category === "lag" || r.category === "team-g")) {
                            const key = r.teamId ?? "?";
                            if (!lagGroups.has(key)) lagGroups.set(key, []);
                            lagGroups.get(key)!.push(`${r.firstName} ${r.lastName}`.trim());
                        }

                        // Mix pairs (dedupe)
                        const mixSeen = new Set<string>();
                        const mixPairs: { n1: string; n2: string }[] = [];
                        for (const r of clubPairs.filter((r) => r.category === "mix-d")) {
                            const n1 = `${r.firstName} ${r.lastName}`.trim();
                            const n2 = r.pairWith ?? "?";
                            const k = [n1, n2].sort().join("|");
                            if (!mixSeen.has(k)) { mixSeen.add(k); mixPairs.push({ n1, n2 }); }
                        }

                        // Dubbel pairs (dedupe)
                        const dubSeen = new Set<string>();
                        const dubPairs: { n1: string; n2: string }[] = [];
                        for (const r of clubPairs.filter((r) => r.category === "dubbel")) {
                            const n1 = `${r.firstName} ${r.lastName}`.trim();
                            const n2 = r.pairWith ?? "?";
                            const k = [n1, n2].sort().join("|");
                            if (!dubSeen.has(k)) { dubSeen.add(k); dubPairs.push({ n1, n2 }); }
                        }

                        // Names of lag members — for showing tags on individual cards
                        const lagMemberMap = new Map<string, string>(); // name → teamName
                        for (const [teamName, members] of lagGroups.entries()) {
                            for (const m of members) lagMemberMap.set(m, teamName);
                        }

                        // Mix/dubbel/lag tags for individual player cards
                        function indivTags(name: string) {
                            const tags: string[] = [];
                            const lagTeam = lagMemberMap.get(name);
                            if (lagTeam) tags.push(`Lag · ${lagTeam}`);
                            if (mixPairs.some(({ n1, n2 }) => n1 === name || n2 === name)) tags.push("Mix");
                            if (dubPairs.some(({ n1, n2 }) => n1 === name || n2 === name)) tags.push("Dubbel");
                            return tags;
                        }

                        // All individually-registered players (lag players also compete individually)
                        const pureIndiv = clubIndiv;

                        const subLabel = (text: string) => (
                            <div style={{ fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--muted)", margin: "0.6rem 0 0.3rem" }}>
                                {text}
                            </div>
                        );

                        return (
                            <section key={club} className="team-club-section">
                                <h3 className="team-club-title">{club}</h3>

                                {/* ── Lag ── */}
                                {lagGroups.size > 0 && (
                                    <>
                                        {subLabel(lang === "sv" ? "Lag" : "Team")}
                                        <div style={{ display: "flex", flexDirection: "column", gap: "0.4rem", marginBottom: "0.25rem" }}>
                                            {[...lagGroups.entries()].map(([teamName, members]) => (
                                                <div key={teamName} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.6rem 0.75rem" }}>
                                                    <strong style={{ fontSize: "0.82rem" }}>{teamName}</strong>
                                                    <div style={{ display: "flex", flexDirection: "column", gap: "0.1rem", marginTop: "0.3rem" }}>
                                                        {members.map((m, i) => (
                                                            <div key={i} style={{ fontSize: "0.85rem", display: "flex", alignItems: "center", gap: "0.4rem" }}>
                                                                <span style={{ color: "var(--muted)", fontSize: "0.75rem", width: "1rem", flexShrink: 0, textAlign: "right" }}>{i + 1}.</span>
                                                                {m}
                                                            </div>
                                                        ))}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </>
                                )}

                                {/* ── Mix ── */}
                                {mixPairs.length > 0 && (
                                    <>
                                        {subLabel("Mix")}
                                        {mixPairs.map(({ n1, n2 }, i) => (
                                            <div key={i} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.5rem 0.75rem", marginBottom: "0.3rem" }}>
                                                <span style={{ fontSize: "0.85rem" }}>{n1} + {n2}</span>
                                            </div>
                                        ))}
                                    </>
                                )}

                                {/* ── Dubbel ── */}
                                {dubPairs.length > 0 && (
                                    <>
                                        {subLabel("Dubbel")}
                                        {dubPairs.map(({ n1, n2 }, i) => (
                                            <div key={i} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.5rem 0.75rem", marginBottom: "0.3rem" }}>
                                                <span style={{ fontSize: "0.85rem" }}>{n1} + {n2}</span>
                                            </div>
                                        ))}
                                    </>
                                )}

                                {/* ── Individuell ── */}
                                {pureIndiv.length > 0 && (
                                    <>
                                        {subLabel(lang === "sv" ? "Individuell" : "Individual")}
                                        <div className="team-player-grid">
                                            {pureIndiv.map((player) => {
                                                const on = selectedPlayerIds.includes(player.id);
                                                const isJunior = player.ageCategory === "junior";
                                                const mode = juniorMode[player.id] ?? "junior";
                                                const gender = juniorGender[player.id] ?? "herr";
                                                const tags = indivTags(player.name);
                                                return (
                                                    <div key={player.id} className={on ? "team-player-card is-pending" : "team-player-card"}
                                                        style={{ display: "flex", flexDirection: "column", gap: "0.25rem", cursor: "default" }}>
                                                        <button type="button" style={{ background: "none", border: "none", padding: 0, textAlign: "left", cursor: "pointer" }}
                                                            aria-pressed={on}
                                                            onClick={() => setSelectedPlayerIds((cur) =>
                                                                on ? cur.filter((x) => x !== player.id) : [...cur, player.id])}>
                                                            <span className="team-player-name">{player.name}</span>
                                                            <span className="team-player-meta">
                                                                {t.sc_class_prefix} {player.classLevel} · {catLabel(player.ageCategory)}
                                                            </span>
                                                        </button>
                                                        {tags.length > 0 && (
                                                            <div style={{ display: "flex", gap: "0.25rem", flexWrap: "wrap" }}>
                                                                {tags.map((tag, i) => chip(tag))}
                                                            </div>
                                                        )}
                                                        {isJunior && on && (
                                                            <div style={{ display: "flex", gap: "0.25rem", flexWrap: "wrap" }} onClick={(e) => e.stopPropagation()}>
                                                                {(["junior", "class", "both"] as const).map((m) => (
                                                                    <button key={m} type="button"
                                                                        style={{ fontSize: "0.7rem", padding: "1px 6px", borderRadius: 4, border: "1px solid currentColor", opacity: mode === m ? 1 : 0.4, fontWeight: mode === m ? 700 : 400, background: "none", cursor: "pointer" }}
                                                                        onClick={() => setJuniorMode((cur) => ({ ...cur, [player.id]: m }))}>
                                                                        {m === "junior" ? "Junior" : m === "class" ? (lang === "sv" ? "Klass" : "Class") : (lang === "sv" ? "Båda" : "Both")}
                                                                    </button>
                                                                ))}
                                                                {(mode === "class" || mode === "both") && (
                                                                    <>
                                                                        <button type="button"
                                                                            style={{ fontSize: "0.7rem", padding: "1px 6px", borderRadius: 4, border: "1px solid currentColor", opacity: gender === "herr" ? 1 : 0.4, fontWeight: gender === "herr" ? 700 : 400, background: "none", cursor: "pointer" }}
                                                                            onClick={() => setJuniorGender((cur) => ({ ...cur, [player.id]: "herr" }))}>
                                                                            {t.reg_mr}
                                                                        </button>
                                                                        <button type="button"
                                                                            style={{ fontSize: "0.7rem", padding: "1px 6px", borderRadius: 4, border: "1px solid currentColor", opacity: gender === "dam" ? 1 : 0.4, fontWeight: gender === "dam" ? 700 : 400, background: "none", cursor: "pointer" }}
                                                                            onClick={() => setJuniorGender((cur) => ({ ...cur, [player.id]: "dam" }))}>
                                                                            {t.reg_mrs}
                                                                        </button>
                                                                    </>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </>
                                )}
                            </section>
                        );
                    });
                })()}
            </div>
        );
    }

    // ── LANE ASSIGNMENT ──
    if (view === "lanes") {
        const activePlayers = players;
        const lanes = Array.from({ length: laneCount }, (_, i) => i + 1);
        return (
            <div className="admin-page">
                <div className="admin-page-header">
                    <div>
                        <p className="eyebrow">{selectedComp?.name}</p>
                        <h1>{t.sc_lane_eyebrow}</h1>
                        <p>
                            {Object.keys(laneAssignments).length}{" "}
                            {lang === "sv" ? "av" : "of"}{" "}
                            {activePlayers.length} {t.sc_player_p}{" "}
                            {lang === "sv" ? "tilldelade." : "assigned."}
                        </p>
                    </div>
                    <button className="secondary-action roster-back-button" type="button" onClick={goBack}>
                        <ArrowLeft size={17} aria-hidden="true" /> {t.sc_back}
                    </button>
                </div>

                <section className="score-controls">
                    <button className="secondary-action score-button" type="button" onClick={saveFlow}>
                        <Save size={15} aria-hidden="true" /> {status === "saved" ? (lang === "sv" ? "Sparat!" : "Saved!") : (lang === "sv" ? "Spara" : "Save")}
                    </button>
                    <button className="primary-action score-button" type="button" onClick={proceedFromLanes}>
                        {t.sc_lane_cont}
                    </button>
                </section>

                <div className="lane-selector-row">
                    {lanes.map((lane) => {
                        const count = activePlayers.filter((p) => laneAssignments[p.id] === lane).length;
                        return (
                            <button key={lane} type="button"
                                className={activeLane === lane ? "lane-chip active" : "lane-chip"}
                                onClick={() => setActiveLane(activeLane === lane ? null : lane)}>
                                {t.sc_lane_prefix} {lane}
                                <span className="lane-chip-count">{count}</span>
                            </button>
                        );
                    })}
                </div>

                {activeLane ? (
                    compClubs.map((club) => {
                        const cp = activePlayers.filter((p) => (p.club || "—") === club);
                        return (
                            <section key={club} className="team-club-section">
                                <h3 className="team-club-title">{club}</h3>
                                <div className="team-player-grid">
                                    {cp.map((player) => {
                                        const playerLane = laneAssignments[player.id];
                                        const onActive   = playerLane === activeLane;
                                        const onOther    = playerLane !== undefined && !onActive;
                                        return (
                                            <button key={player.id} type="button"
                                                className={["team-player-card", onActive ? "is-pending" : "", onOther ? "is-assigned" : ""].filter(Boolean).join(" ")}
                                                onClick={() => toggleLanePlayer(player.id)}>
                                                <span className="team-player-name">{player.name}</span>
                                                <span className="team-player-meta">
                                                    {t.sc_class_prefix} {player.classLevel} · {catLabel(player.ageCategory)}
                                                </span>
                                                {playerLane && <span className="team-badge">{t.sc_lane_prefix} {playerLane}</span>}
                                            </button>
                                        );
                                    })}
                                </div>
                            </section>
                        );
                    })
                ) : (
                    <p className="form-message">{t.sc_select_lane_hint}</p>
                )}
            </div>
        );
    }

    // ── TEAM SETUP ──
    if (view === "teams") {
        const assignedIds = new Set(teamAssignments.flatMap((tm) => tm.playerIds));
        const activeTeam  = teamAssignments.find((tm) => tm.id === activeTeamId) ?? null;
        const activeTeamFull = (activeTeam?.playerIds.length ?? 0) >= 4;
        const completeCount  = teamAssignments.filter((tm) => tm.playerIds.length === 4).length;

        return (
            <div className="admin-page">
                <div className="admin-page-header">
                    <div>
                        <p className="eyebrow">{selectedComp?.name}</p>
                        <h1>{t.sc_team_eyebrow}</h1>
                        <p>
                            {completeCount} {completeCount === 1 ? t.sc_team_s : t.sc_team_p}{" "}
                            {lang === "sv" ? "kompletta." : "complete."}
                        </p>
                    </div>
                    <button className="secondary-action roster-back-button" type="button" onClick={goBack}>
                        <ArrowLeft size={17} aria-hidden="true" /> {t.sc_back}
                    </button>
                </div>

                <section className="score-controls">
                    <button className="secondary-action score-button" type="button" onClick={addTeam}>
                        {t.sc_add_team}
                    </button>
                    <button className="secondary-action score-button" type="button" onClick={saveFlow}>
                        <Save size={15} aria-hidden="true" /> {status === "saved" ? (lang === "sv" ? "Sparat!" : "Saved!") : (lang === "sv" ? "Spara" : "Save")}
                    </button>
                    <button className="primary-action score-button" type="button"
                        onClick={() => { saveTeams(teamAssignments); setView("scoring"); }}>
                        {t.sc_continue_scoring}
                    </button>
                </section>

                {teamAssignments.length === 0 ? (
                    <p className="form-message">{t.sc_add_team_hint}</p>
                ) : (
                    <div className="team-slot-row">
                        {teamAssignments.map((team) => {
                            const isActive   = team.id === activeTeamId;
                            const isComplete = team.playerIds.length === 4;
                            return (
                                <div key={team.id}
                                    className={["team-slot-card", isActive ? "is-active" : "", isComplete ? "is-complete" : ""].filter(Boolean).join(" ")}
                                    role="button" tabIndex={0}
                                    onClick={() => setActiveTeamId(team.id)}
                                    onKeyDown={(e) => e.key === "Enter" && setActiveTeamId(team.id)}>
                                    <div className="team-slot-card-header">
                                        <input className="team-name-input" value={team.name}
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={(e) => updateTeamName(team.id, e.target.value)} />
                                        <button className="team-slot-remove" type="button"
                                            onClick={(e) => { e.stopPropagation(); removeTeam(team.id); }}>×</button>
                                    </div>
                                    <ol className="team-slot-list">
                                        {[0,1,2,3].map((i) => {
                                            const pid  = team.playerIds[i];
                                            const name = pid ? players.find((p) => p.id === pid)?.name : null;
                                            return (
                                                <li key={i} className={name ? "filled" : "empty"}>
                                                    {name ?? "—"}
                                                    {pid && (
                                                        <button type="button" className="team-slot-unassign"
                                                            onClick={(e) => { e.stopPropagation(); togglePlayerInTeam(pid); setActiveTeamId(team.id); }}>×</button>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ol>
                                    {isComplete && <span className="team-complete-badge">{t.sc_team_complete}</span>}
                                </div>
                            );
                        })}
                    </div>
                )}

                {activeTeamId && (
                    <>
                        <p className="team-pick-label">
                            {lang === "sv" ? "Väljer spelare för" : "Picking players for"}{" "}
                            <strong>{activeTeam?.name}</strong> — {activeTeam?.playerIds.length ?? 0} / 4
                        </p>
                        {compClubs.map((club) => {
                            const cp = players.filter((p) => (p.club || "—") === club);
                            return (
                                <section key={club} className="team-club-section">
                                    <h3 className="team-club-title">{club}</h3>
                                    <div className="team-player-grid">
                                        {cp.map((player) => {
                                            const inActive = activeTeam?.playerIds.includes(player.id) ?? false;
                                            const inOther  = !inActive && assignedIds.has(player.id);
                                            const otherTeam = inOther ? teamAssignments.find((tm) => tm.playerIds.includes(player.id)) : null;
                                            return (
                                                <button key={player.id} type="button"
                                                    className={["team-player-card", inActive ? "is-pending" : "", inOther ? "is-assigned" : ""].filter(Boolean).join(" ")}
                                                    disabled={activeTeamFull && !inActive && !inOther}
                                                    onClick={() => togglePlayerInTeam(player.id)}>
                                                    <span className="team-player-name">{player.name}</span>
                                                    <span className="team-player-meta">
                                                        {t.sc_class_prefix} {player.classLevel} · {catLabel(player.ageCategory)}
                                                    </span>
                                                    {otherTeam && <span className="team-badge">{otherTeam.name}</span>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </section>
                            );
                        })}
                    </>
                )}
            </div>
        );
    }

    // ── SCORING ──
    const rankings   = rankPlayers(players);
    const rankMap    = new Map(rankings.map((r) => [r.id, r]));
    const scoringRows = players.map((p) => rankMap.get(p.id)!).filter(Boolean);
    const tiedTotals = (() => {
        const counts = new Map<number, number>();
        for (const p of rankings) counts.set(p.total, (counts.get(p.total) ?? 0) + 1);
        return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([s]) => s));
    })();
    const hasTies = tiedTotals.size > 0;
    const visibleRows = scoringRows.filter((p) =>
        (classFilter === "all" || p.classLevel === classFilter) &&
        (laneScoreFilter === "all" || laneAssignments[p.id] === laneScoreFilter)
    );

    return (
        <div className="admin-page">
            <div className="admin-page-header">
                <div>
                    <p className="eyebrow">{t.sc_eyebrow_scoring}</p>
                    <h1>{selectedComp?.name}</h1>
                    <p>{typeName(typeIds, lang)} · {players.length} {t.sc_player_p}</p>
                </div>
                <button className="secondary-action roster-back-button" type="button" onClick={goBack}>
                    <ArrowLeft size={17} aria-hidden="true" /> {t.sc_back}
                </button>
            </div>

            <section className="score-controls">
                <label>
                    {t.sc_class_label}
                    <select value={classFilter}
                        onChange={(e) => setClassFilter(e.target.value === "all" ? "all" : Number(e.target.value) as ClassLevel)}>
                        <option value="all">{t.sc_all_classes}</option>
                        {([1,2,3,4] as ClassLevel[]).map((n) => <option key={n} value={n}>{t.sc_class_prefix} {n}</option>)}
                    </select>
                </label>
                {laneCount > 1 && (
                    <label>
                        {t.sc_lane_label}
                        <select value={laneScoreFilter}
                            onChange={(e) => setLaneScoreFilter(e.target.value === "all" ? "all" : Number(e.target.value))}>
                            <option value="all">{t.sc_all_lanes}</option>
                            {Array.from({ length: laneCount }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>{t.sc_lane_prefix} {n}</option>
                            ))}
                        </select>
                    </label>
                )}
                <div className="score-dropdown-wrap" ref={preCompRef}>
                    <button className="secondary-action score-button" type="button"
                        onClick={() => setPreCompOpen((v) => !v)}>
                        <ClipboardList size={17} aria-hidden="true" />
                        {lang === "sv" ? "Inför tävlingen" : "Before contest"}
                        <ChevronDown size={14} className={preCompOpen ? "login-chevron open" : "login-chevron"} aria-hidden="true" />
                    </button>
                    {preCompOpen && (
                        <div className="score-dropdown">
                            <button className="score-dropdown-item" type="button"
                                onClick={() => { setPreCompOpen(false); printStartordning({ competitionName: selectedComp?.name ?? "", players, laneAssignments, laneCount, teamAssignments, laneFilter: laneScoreFilter, lang }); }}>
                                <ClipboardList size={15} aria-hidden="true" /> {lang === "sv" ? "Startordning" : "Start list"}
                            </button>
                            <button className="score-dropdown-item" type="button"
                                onClick={() => { setPreCompOpen(false); setPrintProtoLanes([]); setPrintProtoRounds([]); setPrintProtoOpen(true); }}>
                                <ClipboardList size={15} aria-hidden="true" /> {lang === "sv" ? "Domarprotokoll" : "Protocol"}
                            </button>
                            <button className="score-dropdown-item" type="button"
                                onClick={() => { setPreCompOpen(false); printLaguppställning({ competitionName: selectedComp?.name ?? "", players, teamAssignments, lang }); }}>
                                <ClipboardList size={15} aria-hidden="true" /> {lang === "sv" ? "Laguppställning" : "Team lineup"}
                            </button>
                        </div>
                    )}
                </div>
                <div className="score-dropdown-wrap" ref={teamMenuRef}>
                    <button className="secondary-action score-button" type="button"
                        onClick={() => setTeamMenuOpen((v) => !v)}>
                        <Users size={17} aria-hidden="true" />
                        {lang === "sv" ? "Lag & spelare" : "Teams & players"}
                        <ChevronDown size={14} className={teamMenuOpen ? "login-chevron open" : "login-chevron"} aria-hidden="true" />
                    </button>
                    {teamMenuOpen && (
                        <div className="score-dropdown">
                            <button className="score-dropdown-item" type="button"
                                onClick={() => { setTeamMenuOpen(false); setView("teams"); }}>
                                <Users size={15} aria-hidden="true" /> {lang === "sv" ? "Ändra lag" : "Edit teams"}
                            </button>
                            <button className="score-dropdown-item" type="button"
                                onClick={() => { setTeamMenuOpen(false); setAddPlayerOpen(true); setAddPlayerSearch(""); setAddPlayerLane(activeLane ?? 1); setAddPlayerTab("search"); }}>
                                <Plus size={15} aria-hidden="true" /> {lang === "sv" ? "Lägg till spelare" : "Add player"}
                            </button>
                        </div>
                    )}
                </div>
                <label
                    className={view === "scoring" ? "secondary-action score-button scan-btn" : "secondary-action score-button scan-btn scan-btn--disabled"}
                    style={{ cursor: view === "scoring" ? "pointer" : "not-allowed" }}
                    title={view !== "scoring" ? (lang === "sv" ? "Starta en tävling för att skanna protokoll" : "Start a competition to scan a protocol") : undefined}
                >
                    <ScanLine size={17} aria-hidden="true" />
                    {lang === "sv" ? "📷 Skanna protokoll" : "📷 Scan protocol"}
                    <input ref={scanFileRef} type="file" accept="image/*" capture="environment"
                        style={{ display: "none" }} onChange={view === "scoring" ? handleScanFile : undefined} />
                </label>
                <label className="secondary-action score-button" style={{ cursor: "pointer" }}>
                    <FileSpreadsheet size={17} aria-hidden="true" /> {lang === "sv" ? "Importera CSV" : "Import CSV"}
                    <input type="file" accept=".csv" style={{ display: "none" }}
                        onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleCsvFile(file);
                            e.target.value = "";
                        }} />
                </label>
                <button
                    className={isPaused ? "primary-action score-button" : "secondary-action score-button"}
                    type="button"
                    onClick={togglePause}
                    title={isPaused ? (lang === "sv" ? "Publiken ser inga resultat just nu" : "Public cannot see results right now") : ""}
                >
                    {isPaused
                        ? <><Play size={17} aria-hidden="true" />{lang === "sv" ? "Visa liveresultat" : "Show live results"}</>
                        : <><Pause size={17} aria-hidden="true" />{lang === "sv" ? "Pausa liveresultat" : "Pause live results"}</>}
                </button>
                <a className="primary-action score-button" href="/results" target="_blank" rel="noopener noreferrer">
                    <Trophy size={17} aria-hidden="true" /> {lang === "sv" ? "Resultat" : "Results"}
                </a>
                <button className="primary-action score-button" type="button" onClick={saveScores}>
                    <Save size={17} aria-hidden="true" /> {t.sc_save_scores}
                </button>
                <button className="danger-action score-button" type="button" onClick={() => setShowEndConfirm(true)}>
                    <XCircle size={17} aria-hidden="true" /> {lang === "sv" ? "Avsluta tävling" : "End contest"}
                </button>
            </section>

            {showEndConfirm && (
                <div className="modal-overlay" onClick={() => setShowEndConfirm(false)}>
                    <div className="modal-card" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
                        <h2 style={{ marginBottom: "0.5rem" }}>{lang === "sv" ? "Avsluta tävling?" : "End contest?"}</h2>
                        <p style={{ marginBottom: "1.25rem", color: "var(--text-muted)" }}>
                            {lang === "sv"
                                ? "Resultaten sparas och kan ses igen under Historik. Liveresultaten stängs av för publiken."
                                : "Results will be saved and can be viewed under History. Live results will be hidden from the public."}
                        </p>
                        <div style={{ display: "flex", gap: "0.75rem", justifyContent: "flex-end" }}>
                            <button className="secondary-action score-button" type="button" onClick={() => setShowEndConfirm(false)}>
                                {lang === "sv" ? "Avbryt" : "Cancel"}
                            </button>
                            <button className="danger-action score-button" type="button" onClick={endContest}>
                                <XCircle size={16} aria-hidden="true" /> {lang === "sv" ? "Ja, avsluta" : "Yes, end it"}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {status !== "idle" && (
                <p className="form-message">
                    {status === "saved" ? t.club_own_saved : (lang === "sv" ? "Poäng återställda." : "Scores reset.")}
                </p>
            )}

            {printProtoOpen && (() => {
                const numRounds  = 10;
                const activeLanes = laneCount > 1 ? Array.from({ length: laneCount }, (_, i) => i + 1) : [];
                const selLanes   = printProtoLanes.length > 0 ? printProtoLanes : activeLanes.length > 0 ? activeLanes : [1];
                const selRounds  = printProtoRounds.length > 0 ? printProtoRounds : Array.from({ length: numRounds }, (_, i) => i + 1);
                const totalPages = selLanes.length * selRounds.length;

                function comboKey(l: number, r: number) { return `${currentRunId}-l${l}-r${r}`; }
                function toggleLane(n: number) {
                    setPrintProtoLanes((prev) => prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n]);
                }
                function toggleRound(n: number) {
                    setPrintProtoRounds((prev) => prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n]);
                }

                return (
                    <div className="modal-overlay" onClick={() => setPrintProtoOpen(false)}>
                        <div className="modal-card print-proto-modal" onClick={(e) => e.stopPropagation()}>
                            <h2 className="modal-title">{lang === "sv" ? "Skriv ut domarprotokoll" : "Print protocol"}</h2>

                            {activeLanes.length > 0 && (
                                <div className="print-proto-row">
                                    <span className="print-proto-label">{lang === "sv" ? "Bana" : "Lane"}</span>
                                    <div className="print-proto-pills">
                                        <button type="button"
                                            className={`print-proto-pill${printProtoLanes.length === 0 ? " active" : ""}`}
                                            onClick={() => setPrintProtoLanes([])}>
                                            {lang === "sv" ? "Alla" : "All"}
                                        </button>
                                        {activeLanes.map((n) => {
                                            const printed = selRounds.every((r) => printedCombos.has(comboKey(n, r)));
                                            const sel = printProtoLanes.includes(n);
                                            return (
                                                <button key={n} type="button"
                                                    className={`print-proto-pill${sel ? " active" : ""}${printed ? " printed" : ""}`}
                                                    onClick={() => toggleLane(n)}>
                                                    {printed && <CheckSquare size={12} style={{ marginRight: 3 }} />}
                                                    {n}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            <div className="print-proto-row">
                                <span className="print-proto-label">{lang === "sv" ? "Omgång" : "Round"}</span>
                                <div className="print-proto-pills">
                                    <button type="button"
                                        className={`print-proto-pill${printProtoRounds.length === 0 ? " active" : ""}`}
                                        onClick={() => setPrintProtoRounds([])}>
                                        {lang === "sv" ? "Alla" : "All"}
                                    </button>
                                    {Array.from({ length: numRounds }, (_, i) => i + 1).map((n) => {
                                        const printed = selLanes.every((l) => printedCombos.has(comboKey(l, n)));
                                        const sel = printProtoRounds.includes(n);
                                        return (
                                            <button key={n} type="button"
                                                className={`print-proto-pill${sel ? " active" : ""}${printed ? " printed" : ""}`}
                                                onClick={() => toggleRound(n)}>
                                                {printed && <CheckSquare size={12} style={{ marginRight: 3 }} />}
                                                {n}
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <p className="print-proto-summary">
                                {totalPages} {lang === "sv" ? "protokoll kommer att skrivas ut" : `protocol${totalPages !== 1 ? "s" : ""} will be printed`}
                            </p>

                            <div className="modal-actions">
                                <button className="secondary-action" type="button" onClick={() => setPrintProtoOpen(false)}>
                                    {lang === "sv" ? "Avbryt" : "Cancel"}
                                </button>
                                <button className="primary-action" type="button" onClick={() => {
                                    setPrintProtoOpen(false);
                                    printProtokoll({ competitionName: selectedComp?.name ?? "", players, laneAssignments, laneCount, laneFilter: printProtoLanes.length > 0 ? printProtoLanes : "all", roundFilter: printProtoRounds.length > 0 ? printProtoRounds : "all", lang });
                                    const next = new Set(printedCombos);
                                    for (const l of selLanes) for (const r of selRounds) next.add(comboKey(l, r));
                                    setPrintedCombos(next);
                                    localStorage.setItem("hsc-printed-protos", JSON.stringify([...next]));
                                }}>
                                    <Download size={15} aria-hidden="true" />
                                    {lang === "sv" ? "Skriv ut" : "Print"}
                                </button>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {scanState === "loading" && (
                <div className="scan-loading">
                    <div className="scan-spinner" />
                    <p>{lang === "sv" ? "Läser protokollet…" : "Reading protocol…"}</p>
                </div>
            )}

            {scanError && scanState === "idle" && (
                <p className="form-message scan-error">
                    {lang === "sv" ? "Skanningsfel: " : "Scan error: "}{scanError}
                    <button type="button" style={{ marginLeft: 8, cursor: "pointer", background: "none", border: "none", fontWeight: 700 }} onClick={() => setScanError("")}>✕</button>
                </p>
            )}

            {scanState === "review" && scanResult && (
                <div className="scan-review-panel">
                    <div className="scan-review-header">
                        <div>
                            <strong>
                                {lang === "sv" ? `📷 Skannat protokoll – Omgång ${scanResult.omgang}, Bana ${scanResult.bana}` : `📷 Scanned protocol – Round ${scanResult.omgang}, Lane ${scanResult.bana}`}
                            </strong>
                            <span className="scan-review-sub">
                                {lang === "sv"
                                    ? `${scanResult.players.filter(r => !r.flaggad).length} av ${scanResult.players.length} rader OK`
                                    : `${scanResult.players.filter(r => !r.flaggad).length} of ${scanResult.players.length} rows OK`}
                            </span>
                        </div>
                        <div className="scan-review-actions">
                            <button type="button" className="secondary-action score-button" onClick={downloadScanCsv}>
                                <Download size={15} aria-hidden="true" /> CSV
                            </button>
                            <button type="button" className="primary-action score-button" onClick={applyScanResult}
                                disabled={scanResult.omgang < 1 || scanResult.omgang > 10}>
                                <Save size={15} aria-hidden="true" />
                                {lang === "sv" ? "Fyll i R" + scanResult.omgang : "Fill R" + scanResult.omgang}
                            </button>
                            <button type="button" className="secondary-action score-button"
                                onClick={() => { setScanState("idle"); setScanResult(null); }}>
                                {lang === "sv" ? "Avbryt" : "Cancel"}
                            </button>
                        </div>
                    </div>
                    <div className="table-shell scan-review-table">
                        <table>
                            <thead>
                                <tr>
                                    <th>{lang === "sv" ? "Namn" : "Name"}</th>
                                    <th>{lang === "sv" ? "Kast" : "Throws"}</th>
                                    <th>{lang === "sv" ? "Beräknad" : "Calculated"}</th>
                                    <th>{lang === "sv" ? "Angiven" : "Written"}</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {scanResult.players.map((row, i) => (
                                    <tr key={i} className={row.flaggad ? "scan-row-flagged" : ""}>
                                        <td>
                                            {row.matchat_namn ?? row.namn}
                                            {!row.matchad_id && <span className="scan-unmatched"> ⚠️</span>}
                                        </td>
                                        <td className="scan-kast">{row.kast.join(" + ")}</td>
                                        <td><strong>{row.beraknad_summa}</strong></td>
                                        <td>{row.angiven_summa ?? "–"}</td>
                                        <td>
                                            {row.flaggad
                                                ? <span className="scan-flag">⚠️ {row.flaggorsak}</span>
                                                : <span className="scan-ok">✅ {lang === "sv" ? "Stämmer" : "OK"}</span>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            <div className="score-entry-shell">
                <table>
                    <thead>
                        <tr>
                            <th>{t.sc_col_player}</th>
                            {Array.from({ length: 10 }, (_, i) => <th key={i}>R{i + 1}</th>)}
                            {hasTies && <th>{t.sc_col_7m}</th>}
                            <th>{t.sc_col_1_5}</th>
                            <th>{t.sc_col_6_10}</th>
                            <th>{t.sc_col_total}</th>
                            <th>{t.sc_col_rank}</th>
                            <th></th>
                        </tr>
                    </thead>
                    <tbody>
                        {visibleRows.map((player) => (
                            <tr key={player.id}>
                                <td>
                                    <strong>{player.name}</strong>
                                    <span>{player.club} · {t.sc_class_prefix} {player.classLevel} · </span>
                                    <button type="button" className="cat-badge-btn"
                                        title="Klicka för att ändra kategori"
                                        onClick={() => {
                                            const order: AgeCategory[] = ["herr", "dam", "junior", "minior"];
                                            const next = order[(order.indexOf(player.ageCategory) + 1) % order.length];
                                            setPlayers((cur) => cur.map((p) => p.id === player.id ? { ...p, ageCategory: next } : p));
                                        }}>
                                        {catLabel(player.ageCategory)}
                                    </button>
                                </td>
                                {player.rounds.map((round, idx) => (
                                    <td key={idx}>
                                        <input type="number" inputMode="numeric" min={0} max={100}
                                            value={round} aria-label={`${player.name} R${idx + 1}`}
                                            onChange={(e) => updateRound(player.id, idx, e.target.value)} />
                                    </td>
                                ))}
                                {hasTies && (
                                    <td>
                                        {tiedTotals.has(player.total)
                                            ? <input type="number" inputMode="numeric" min={0}
                                                value={player.sevenMeters}
                                                aria-label={`${player.name} 7m`}
                                                onChange={(e) => {
                                                    const v = Math.max(0, Number(e.target.value) || 0);
                                                    setPlayers((cur) => cur.map((p) => p.id === player.id ? { ...p, sevenMeters: v } : p));
                                                }} />
                                            : null}
                                    </td>
                                )}
                                <td>{player.firstHalf}</td>
                                <td>{player.secondHalf}</td>
                                <td><strong>{player.total}</strong></td>
                                <td>{player.rank}</td>
                                <td style={{ whiteSpace: "nowrap" }}>
                                    <button type="button" className="player-remove-btn"
                                        title={lang === "sv" ? "Redigera spelare" : "Edit player"}
                                        onClick={() => {
                                            setEditPlayerId(player.id);
                                            setEditPlayerForm({ name: player.name, club: player.club, classLevel: player.classLevel, ageCategory: player.ageCategory });
                                        }}>✎</button>
                                    <button type="button" className="player-remove-btn"
                                        title={lang === "sv" ? "Ta bort spelare" : "Remove player"}
                                        onClick={() => {
                                            if (confirm(`${lang === "sv" ? "Ta bort" : "Remove"} ${player.name}?`))
                                                setPlayers((cur) => cur.filter((p) => p.id !== player.id));
                                        }}>✕</button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* ── Team rename strip ──────────────────────────────────────── */}
            {teamAssignments.length > 0 && (
                <div className="team-rename-strip">
                    <span className="team-rename-label">{lang === "sv" ? "Lagnamn:" : "Team names:"}</span>
                    {teamAssignments.map((tm) => (
                        <input key={tm.id} className="team-rename-input" value={tm.name}
                            onChange={(e) => updateTeamName(tm.id, e.target.value)} />
                    ))}
                </div>
            )}

            {/* ── Add player modal ───────────────────────────────────────── */}
            {addPlayerOpen && (() => {
                const currentIds = new Set(players.map((p) => p.id));
                const q = addPlayerSearch.toLowerCase().trim();
                const candidates = compPlayers
                    .filter((p) => !currentIds.has(p.id))
                    .filter((p) => !q || p.name.toLowerCase().includes(q) || (p.club ?? "").toLowerCase().includes(q))
                    .slice(0, 30);
                return (
                    <div className="modal-overlay" onClick={() => setAddPlayerOpen(false)}>
                        <div className="modal-card photo-modal" onClick={(e) => e.stopPropagation()}>
                            <div className="photo-modal-header">
                                <h2><Plus size={20} /> {lang === "sv" ? "Lägg till spelare" : "Add player"}</h2>
                                <button className="photo-modal-close" onClick={() => setAddPlayerOpen(false)}>✕</button>
                            </div>
                            {laneCount > 1 && (
                                <div className="add-player-lane-row">
                                    <span>{lang === "sv" ? "Bana:" : "Lane:"}</span>
                                    {Array.from({ length: laneCount }, (_, i) => i + 1).map((n) => (
                                        <button key={n} type="button"
                                            className={addPlayerLane === n ? "lane-count-btn active" : "lane-count-btn"}
                                            onClick={() => setAddPlayerLane(n)}>{n}</button>
                                    ))}
                                </div>
                            )}

                            <div className="add-player-tabs">
                                <button type="button" className={addPlayerTab === "search" ? "active" : ""} onClick={() => setAddPlayerTab("search")}>
                                    {lang === "sv" ? "Sök i register" : "Search roster"}
                                </button>
                                <button type="button" className={addPlayerTab === "new" ? "active" : ""} onClick={() => setAddPlayerTab("new")}>
                                    {lang === "sv" ? "Ny spelare" : "New player"}
                                </button>
                            </div>

                            {addPlayerTab === "new" ? (
                                <div className="add-player-new-form">
                                    <div className="field-grid">
                                        <label>{lang === "sv" ? "Förnamn" : "First name"}
                                            <input value={newPlayerForm.firstName} onChange={(e) => setNewPlayerForm((f) => ({ ...f, firstName: e.target.value }))} />
                                        </label>
                                        <label>{lang === "sv" ? "Efternamn" : "Last name"}
                                            <input value={newPlayerForm.lastName} onChange={(e) => setNewPlayerForm((f) => ({ ...f, lastName: e.target.value }))} />
                                        </label>
                                        <label>{lang === "sv" ? "Klubb" : "Club"}
                                            <input value={newPlayerForm.club} onChange={(e) => setNewPlayerForm((f) => ({ ...f, club: e.target.value }))} />
                                        </label>
                                        <label>{lang === "sv" ? "Klass" : "Class"}
                                            <select value={newPlayerForm.classLevel} onChange={(e) => setNewPlayerForm((f) => ({ ...f, classLevel: Number(e.target.value) as ClassLevel }))}>
                                                {([1,2,3,4] as ClassLevel[]).map((n) => <option key={n} value={n}>{n}</option>)}
                                            </select>
                                        </label>
                                        <label>{lang === "sv" ? "Kategori" : "Category"}
                                            <select value={newPlayerForm.ageCategory} onChange={(e) => setNewPlayerForm((f) => ({ ...f, ageCategory: e.target.value as AgeCategory }))}>
                                                <option value="herr">{t.reg_mr}</option>
                                                <option value="dam">{t.reg_mrs}</option>
                                                <option value="junior">{t.reg_junior}</option>
                                                <option value="minior">{t.reg_minior}</option>
                                            </select>
                                        </label>
                                    </div>
                                    <div className="photo-actions">
                                        <button type="button" className="primary-action"
                                            disabled={!newPlayerForm.firstName.trim()}
                                            onClick={() => {
                                                const name = `${newPlayerForm.firstName.trim()} ${newPlayerForm.lastName.trim()}`.trim();
                                                const newP: PlayerScore = {
                                                    id: `new-${Date.now()}`,
                                                    name,
                                                    club: newPlayerForm.club,
                                                    classLevel: newPlayerForm.classLevel,
                                                    ageCategory: newPlayerForm.ageCategory,
                                                    rounds: Array(10).fill(0),
                                                    bonusHits: Array(10).fill(false),
                                                    sevenMeters: 0,
                                                };
                                                setPlayers((cur) => [...cur, newP]);
                                                if (laneCount > 1) setLaneAssignments((cur) => ({ ...cur, [newP.id]: addPlayerLane }));
                                                setNewPlayerForm({ firstName: "", lastName: "", club: "", classLevel: 4, ageCategory: "herr" });
                                                setAddPlayerOpen(false);
                                            }}>
                                            {lang === "sv" ? "Lägg till" : "Add"}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                            <>
                            <input className="add-player-search" autoFocus
                                placeholder={lang === "sv" ? "Sök namn eller klubb…" : "Search name or club…"}
                                value={addPlayerSearch}
                                onChange={(e) => setAddPlayerSearch(e.target.value)} />
                            <div className="add-player-list">
                                {candidates.length === 0
                                    ? <p className="form-message">{lang === "sv" ? "Inga spelare hittades." : "No players found."}</p>
                                    : candidates.map((p) => (
                                        <button key={p.id} type="button" className="add-player-row"
                                            onClick={() => {
                                                setPlayers((cur) => [...cur, { ...p, rounds: Array(10).fill(0), sevenMeters: 0 }]);
                                                if (laneCount > 1) setLaneAssignments((cur) => ({ ...cur, [p.id]: addPlayerLane }));
                                                setAddPlayerOpen(false);
                                            }}>
                                            <strong>{p.name}</strong>
                                            <span>{p.club} · {t.sc_class_prefix} {p.classLevel} · {catLabel(p.ageCategory)}</span>
                                        </button>
                                    ))
                                }
                            </div>
                            </>
                            )}
                        </div>
                    </div>
                );
            })()}

            {/* ── Edit player modal ─────────────────────────────────────── */}
            {editPlayerId && (
                <div className="modal-overlay" onClick={() => setEditPlayerId(null)}>
                    <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 360 }}>
                        <div className="photo-modal-header">
                            <h2>{lang === "sv" ? "Redigera spelare" : "Edit player"}</h2>
                            <button className="photo-modal-close" onClick={() => setEditPlayerId(null)}>✕</button>
                        </div>
                        <div className="add-player-new-form">
                            <div className="field-grid">
                                <label>{lang === "sv" ? "Namn" : "Name"}
                                    <input value={editPlayerForm.name} onChange={(e) => setEditPlayerForm((f) => ({ ...f, name: e.target.value }))} />
                                </label>
                                <label>{lang === "sv" ? "Klubb" : "Club"}
                                    <input value={editPlayerForm.club} onChange={(e) => setEditPlayerForm((f) => ({ ...f, club: e.target.value }))} />
                                </label>
                                <label>{lang === "sv" ? "Klass" : "Class"}
                                    <select value={editPlayerForm.classLevel} onChange={(e) => setEditPlayerForm((f) => ({ ...f, classLevel: Number(e.target.value) as ClassLevel }))}>
                                        {([1,2,3,4] as ClassLevel[]).map((n) => <option key={n} value={n}>{n}</option>)}
                                    </select>
                                </label>
                                <label>{lang === "sv" ? "Kategori" : "Category"}
                                    <select value={editPlayerForm.ageCategory} onChange={(e) => setEditPlayerForm((f) => ({ ...f, ageCategory: e.target.value as AgeCategory }))}>
                                        <option value="herr">{t.reg_mr}</option>
                                        <option value="dam">{t.reg_mrs}</option>
                                        <option value="junior">{t.reg_junior}</option>
                                        <option value="minior">{t.reg_minior}</option>
                                    </select>
                                </label>
                            </div>
                            <div className="photo-actions">
                                <button type="button" className="primary-action"
                                    disabled={!editPlayerForm.name.trim()}
                                    onClick={() => {
                                        setPlayers((cur) => cur.map((p) => p.id === editPlayerId ? { ...p, ...editPlayerForm } : p));
                                        setEditPlayerId(null);
                                    }}>
                                    {lang === "sv" ? "Spara" : "Save"}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ── CSV import modal ───────────────────────────────────────── */}
            {csvStep !== "closed" && (
                <div className="modal-overlay" onClick={() => setCsvStep("closed")}>
                    <div className="modal-card photo-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="photo-modal-header">
                            <h2><FileSpreadsheet size={20} /> {lang === "sv" ? "Importera CSV-poäng" : "Import CSV scores"}</h2>
                            <button className="photo-modal-close" onClick={() => setCsvStep("closed")}>✕</button>
                        </div>

                        {csvError && <p className="photo-error">{csvError}</p>}

                        {csvStep === "review" && (() => {
                            const rounds = [...new Set(csvMatches.map((m) => m.round))].sort((a, b) => a - b);
                            return (
                                <>
                                    <p className="photo-hint">
                                        {lang === "sv"
                                            ? `Hittade poäng för omgång ${rounds.map((r) => `R${r}`).join(", ")}. Kontrollera matchningarna och tryck Tillämpa.`
                                            : `Found scores for round ${rounds.map((r) => `R${r}`).join(", ")}. Check matches and press Apply.`}
                                    </p>
                                    <div className="photo-review-table">
                                        <table>
                                            <thead>
                                                <tr>
                                                    <th>{lang === "sv" ? "Omgång" : "Round"}</th>
                                                    <th>{lang === "sv" ? "CSV-namn" : "CSV name"}</th>
                                                    <th>{lang === "sv" ? "Matchar" : "Matches"}</th>
                                                    <th>{lang === "sv" ? "Poäng" : "Score"}</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {csvMatches.map((m, i) => (
                                                    <tr key={i} className={m.matchedId ? "" : "photo-unmatched"}>
                                                        <td>R{m.round}</td>
                                                        <td>{m.csvName}</td>
                                                        <td>
                                                            <select
                                                                value={m.matchedId ?? ""}
                                                                onChange={(e) => setCsvMatches((cur) =>
                                                                    cur.map((cm, j) => j === i ? { ...cm, matchedId: e.target.value || null } : cm)
                                                                )}
                                                            >
                                                                <option value="">– {lang === "sv" ? "ingen" : "none"} –</option>
                                                                {players.map((p) => (
                                                                    <option key={p.id} value={p.id}>{p.name}</option>
                                                                ))}
                                                            </select>
                                                        </td>
                                                        <td><strong>{m.score}</strong></td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                    <div className="photo-actions">
                                        <button className="secondary-action" onClick={() => setCsvStep("closed")}>
                                            {lang === "sv" ? "Avbryt" : "Cancel"}
                                        </button>
                                        <button className="primary-action" onClick={applyCsvScores}>
                                            {lang === "sv" ? "Tillämpa poäng" : "Apply scores"}
                                        </button>
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                </div>
            )}

            {/* ── Photo import modal ─────────────────────────────────────── */}
            {photoStep !== "closed" && (
                <div className="modal-overlay" onClick={() => setPhotoStep("closed")}>
                    <div className="modal-card photo-modal" onClick={(e) => e.stopPropagation()}>
                        <div className="photo-modal-header">
                            <h2><Camera size={20} /> {lang === "sv" ? "Importera poäng från foto" : "Import scores from photo"}</h2>
                            <button className="photo-modal-close" onClick={() => setPhotoStep("closed")}>✕</button>
                        </div>

                        {photoStep === "upload" && (
                            <>
                                <p className="photo-hint">
                                    {lang === "sv"
                                        ? "Ta ett foto av protokollet och välj det nedan. Claude läser av namnen och poängen automatiskt."
                                        : "Take a photo of the scorecard and select it below. Claude will read names and scores automatically."}
                                </p>
                                <label className="photo-upload-btn">
                                    <Camera size={22} />
                                    {lang === "sv" ? "Välj foto / kamera" : "Choose photo / camera"}
                                    <input
                                        type="file"
                                        accept="image/*"
                                        capture="environment"
                                        onChange={(e) => {
                                            const file = e.target.files?.[0];
                                            if (file) handlePhotoFile(file);
                                            e.target.value = "";
                                        }}
                                    />
                                </label>
                                {photoError && <p className="photo-error">{photoError}</p>}
                            </>
                        )}

                        {photoStep === "analyzing" && (
                            <div className="photo-analyzing">
                                <div className="photo-spinner" />
                                <p>{lang === "sv" ? "Claude analyserar bilden…" : "Claude is analyzing the image…"}</p>
                            </div>
                        )}

                        {photoStep === "review" && (
                            <>
                                <div className="photo-half-select">
                                    <span>{lang === "sv" ? "Omgångar:" : "Rounds:"}</span>
                                    <label>
                                        <input type="radio" checked={photoHalf === "first"} onChange={() => setPhotoHalf("first")} />
                                        {lang === "sv" ? "Första halvlek (R1–R5)" : "First half (R1–R5)"}
                                    </label>
                                    <label>
                                        <input type="radio" checked={photoHalf === "second"} onChange={() => setPhotoHalf("second")} />
                                        {lang === "sv" ? "Andra halvlek (R6–R10)" : "Second half (R6–R10)"}
                                    </label>
                                </div>

                                <div className="photo-review-table">
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>{lang === "sv" ? "Igenkänt" : "Recognized"}</th>
                                                <th>{lang === "sv" ? "Matchar" : "Matches"}</th>
                                                <th>1</th><th>2</th><th>3</th><th>4</th><th>5</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {photoMatches.map((m, i) => (
                                                <tr key={i} className={m.matchedId ? "" : "photo-unmatched"}>
                                                    <td>{m.name}</td>
                                                    <td>
                                                        <select
                                                            value={m.matchedId ?? ""}
                                                            onChange={(e) => setPhotoMatches((cur) =>
                                                                cur.map((pm, j) => j === i ? { ...pm, matchedId: e.target.value || null } : pm)
                                                            )}
                                                        >
                                                            <option value="">– {lang === "sv" ? "ingen" : "none"} –</option>
                                                            {players.map((p) => (
                                                                <option key={p.id} value={p.id}>{p.name}</option>
                                                            ))}
                                                        </select>
                                                    </td>
                                                    {m.rounds.map((r, ri) => <td key={ri}>{r || "–"}</td>)}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>

                                <div className="photo-actions">
                                    <button className="secondary-action" onClick={() => setPhotoStep("upload")}>
                                        {lang === "sv" ? "Nytt foto" : "New photo"}
                                    </button>
                                    <button className="primary-action" onClick={applyPhotoScores}>
                                        {lang === "sv" ? "Tillämpa poäng" : "Apply scores"}
                                    </button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

// ── Club dashboard ────────────────────────────────────────────────────────────

export default function ClubPage() {
    const { t, lang } = useLanguage();
    const { players: basePlayers, loading: baseLoading } = usePlayers();
    const { competitions: allCompetitions, refresh: refreshCompetitions } = useCompetitions();
    const knownClubs = useMemo(
        () => [...new Set(basePlayers.map((p) => p.club).filter(Boolean))].sort((a, b) => a.localeCompare(b, "sv")),
        [basePlayers],
    );

    const [clubName, setClubName] = useState<string | null>(getSavedSession);
    const [tab, setTab]           = useState<"players" | "competition" | "our" | "settings">("players");
    const [players,  setPlayers]  = useState<ClubPlayer[]>([]);
    const [syncError, setSyncError] = useState<string | null>(null);

    useEffect(() => {
        if (!clubName) return;
        setOnline(clubName);
        const stopHeartbeat = startHeartbeat(clubName);
        return () => {
            stopHeartbeat();
            setOffline(clubName);
        };
    }, [clubName]);

    useEffect(() => {
        if (baseLoading || !clubName) return;
        const name = clubName;
        (async () => {
            const [rejectedAddIds, { approvedIds: approvedDelIds, rejectedIds: rejectedDelIds }] = await Promise.all([
                loadRejectedAddIds(name),
                loadResolvedDeleteChanges(name),
            ]);
            let roster = loadClubRoster(name, basePlayers);

            // Remove club-* players whose add was rejected
            if (rejectedAddIds.size > 0) {
                const cleaned = roster.filter((p) => !rejectedAddIds.has(p.id));
                if (cleaned.length !== roster.length) saveClubRoster(name, cleaned);
                roster = cleaned;
            }

            // Admin approved delete → actually remove from roster
            // Admin rejected delete → restore (unmark pendingDelete)
            if (approvedDelIds.size > 0 || rejectedDelIds.size > 0) {
                let changed = false;
                roster = roster
                    .filter((p) => { if (approvedDelIds.has(p.id)) { changed = true; return false; } return true; })
                    .map((p) => {
                        if (p.pendingDelete && rejectedDelIds.has(p.id)) { changed = true; return { ...p, pendingDelete: false }; }
                        return p;
                    });
                if (changed) saveClubRoster(name, roster);
            }
            const { data: regData } = await supabase
                .from('registrations')
                .select('first_name,last_name,club,category,title,created_at')
                .eq('club', name)
                .not('category', 'in', `(${PAIR_CATS.join(',')})`);
            const rosterNames = new Set(roster.map((p) => p.name.toLowerCase()));
            const fromRegs: ClubPlayer[] = (regData ?? [])
                .filter((r: { first_name: string; last_name: string }) => !rosterNames.has(`${r.first_name} ${r.last_name}`.trim().toLowerCase()))
                .map((r: { first_name: string; last_name: string; club: string; category: string; title: string; created_at: string }) => ({
                    id: `reg-${r.created_at}`,
                    name: `${r.first_name} ${r.last_name}`.trim(),
                    club: r.club,
                    classLevel: (Number(r.category) || 4) as ClassLevel,
                    ageCategory: titleToAgeCategory(r.title),
                }));
            let merged = fromRegs.length === 0 ? roster : [...roster, ...fromRegs];
            if (fromRegs.length > 0) saveClubRoster(name, merged);

            // If an add-request was approved, the player exists in basePlayers with a player-* ID.
            // Remove the old club-* duplicate so the player doesn't appear twice.
            const baseNames = new Set(basePlayers.map((p) => p.name.toLowerCase()));
            const deduped = merged.filter((p) => !p.id.startsWith("club-") || !baseNames.has(p.name.toLowerCase()));
            if (deduped.length !== merged.length) {
                saveClubRoster(name, deduped);
                merged = deduped;
            }

            setPlayers(merged);
        })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [baseLoading, clubName]);
    const [showAdd,     setShowAdd]     = useState(false);
    const [editPlayer,  setEditPlayer]  = useState<ClubPlayer | null>(null);
    const [newName,     setNewName]     = useState("");
    const [newClass,    setNewClass]    = useState<ClassLevel>(4);
    const [newCategory, setNewCategory] = useState<AgeCategory>("herr");

    const competitions = allCompetitions
        .filter((c) => isCompetitionOpen(c))
        .sort((a, b) => a.date.localeCompare(b.date));
    const [selectedComp,    setSelectedComp]    = useState("");
    const [selectedPlayers, setSelectedPlayers] = useState<string[]>([]);
    const [regStatus,       setRegStatus]       = useState<"idle" | "sent" | "saving" | "error">("idle");
    const [mixPairs,        setMixPairs]        = useState<{ p1Id: string; p2Id: string }[]>([]);
    const [mixP1,           setMixP1]           = useState("");
    const [mixP2,           setMixP2]           = useState("");
    const [regTab,          setRegTab]          = useState<"individual" | "lag" | "mix" | "dubbel" | "junior" | "minior">("individual");
    const [regTeams,        setRegTeams]        = useState<{ id: string; name: string; playerIds: string[] }[]>([]);
    const [regDubbel,       setRegDubbel]       = useState<{ p1Id: string; p2Id: string }[]>([]);
    const [regDubbelP1,     setRegDubbelP1]     = useState("");
    const [regDubbelP2,     setRegDubbelP2]     = useState("");
    const [myRegs,          setMyRegs]          = useState<RegEntry[]>([]);

    useEffect(() => {
        if (tab === "competition") void refreshCompetitions();
    }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!selectedComp || !clubName) { setMyRegs([]); return; }
        supabase
            .from('registrations')
            .select('*')
            .eq('competition_id', selectedComp)
            .eq('club', clubName)
            .order('created_at')
            .then(({ data }) => setMyRegs((data ?? []).map(rowToRegEntry)));
    }, [selectedComp, clubName]);

    if (!clubName) {
        return (
            <ClubLogin
                knownClubs={knownClubs}
                onLogin={(name) => {
                    setClubName(name);
                    setPlayers(loadClubRoster(name, basePlayers));
                }}
            />
        );
    }

    function saveAndSet(next: ClubPlayer[]) {
        if (!clubName) return;
        saveClubRoster(clubName, next);
        setPlayers(next);
        setSyncError(null);
    }

    function handleLogout() {
        sessionStorage.removeItem(CLUB_SESSION_KEY);
        if (clubName) setOffline(clubName);
        setClubName(null);
    }

    function addPlayer(e: FormEvent) {
        e.preventDefault();
        if (!newName.trim()) return;
        const newPlayer = {
            id: `club-${Date.now()}`,
            name: newName.trim(),
            club: clubName ?? "",
            classLevel: newClass,
            ageCategory: newCategory,
        };
        saveAndSet([...players, newPlayer]);
        void submitPendingChange({
            change_type: "add",
            player_id:   newPlayer.id,
            player_name: newPlayer.name,
            club_name:   clubName ?? "",
            old_data:    null,
            new_data:    newPlayer,
        });
        setNewName(""); setNewClass(4); setNewCategory("herr");
        setShowAdd(false);
    }

    function saveEdit() {
        if (!editPlayer) return;
        const before = players.find((p) => p.id === editPlayer.id);
        const updated = players.map((p) => p.id === editPlayer.id ? editPlayer : p);
        // Remove player from this club's list if their club was changed
        const filtered = updated.filter((p) => p.club.toLowerCase() === (clubName ?? "").toLowerCase());
        saveAndSet(filtered);
        if (before && editPlayer.id.startsWith("player-")) {
            void submitPendingChange({
                change_type: "edit",
                player_id:   editPlayer.id,
                player_name: editPlayer.name,
                club_name:   clubName ?? "",
                old_data:    { id: before.id, name: before.name, club: before.club, classLevel: before.classLevel, ageCategory: before.ageCategory },
                new_data:    { id: editPlayer.id, name: editPlayer.name, club: editPlayer.club, classLevel: editPlayer.classLevel, ageCategory: editPlayer.ageCategory },
            });
        }
        setEditPlayer(null);
    }

    function deletePlayer(id: string) {
        const player = players.find((p) => p.id === id);
        if (!player) return;

        if (id.startsWith("player-")) {
            // Master-registry player — submit for approval, mark as pending
            saveAndSet(players.map((p) => p.id === id ? { ...p, pendingDelete: true } : p));
            void submitPendingChange({
                change_type: "delete",
                player_id:   id,
                player_name: player.name,
                club_name:   clubName ?? "",
                old_data:    { id, name: player.name, club: player.club, classLevel: player.classLevel, ageCategory: player.ageCategory },
                new_data:    null,
            });
            return;
        }

        // Locally-added (club-* / reg-*) players: remove immediately, no approval needed
        const name = player.name ?? (lang === "sv" ? "spelaren" : "the player");
        const msg = lang === "sv"
            ? `Är du säker på att du vill ta bort ${name} från klubben?`
            : `Are you sure you want to remove ${name} from the club?`;
        if (!window.confirm(msg)) return;
        saveAndSet(players.filter((p) => p.id !== id));
    }

    function toggleRegPlayer(id: string) {
        setSelectedPlayers((prev) =>
            prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
        );
    }

    function playerToTitle(p: ClubPlayer) {
        return p.ageCategory === "dam" ? "mrs" : p.ageCategory === "junior" ? "junior" : p.ageCategory === "minior" ? "minior" : "mr";
    }
    function playerToEntry(p: ClubPlayer, cat: string, ts: string, extra?: Partial<RegEntry>): RegEntry {
        const [firstName, ...rest] = p.name.split(" ");
        return { firstName, lastName: rest.join(" "), club: p.club, category: cat, title: playerToTitle(p), createdAt: ts, competitionId: selectedComp ?? undefined, ...extra };
    }

    async function submitRegistration(e: FormEvent) {
        e.preventDefault();
        const hasAny = selectedPlayers.length > 0 || mixPairs.length > 0 || regDubbel.length > 0 || regTeams.some((t) => t.playerIds.length > 0);
        if (!selectedComp || !hasAny) return;
        const entries: RegEntry[] = [];

        // Individual
        for (const pid of selectedPlayers) {
            const p = players.find((pl) => pl.id === pid);
            if (p) entries.push(playerToEntry(p, String(p.classLevel), new Date().toISOString()));
        }
        // Mix dubbel
        for (const { p1Id, p2Id } of mixPairs) {
            const p1 = players.find((p) => p.id === p1Id);
            const p2 = players.find((p) => p.id === p2Id);
            if (!p1 || !p2) continue;
            const ts = new Date().toISOString();
            entries.push(playerToEntry(p1, "mix-d", ts, { pairWith: p2.name }));
            entries.push(playerToEntry(p2, "mix-d", ts + "-2", { pairWith: p1.name }));
        }
        // Dubbel
        for (const { p1Id, p2Id } of regDubbel) {
            const p1 = players.find((p) => p.id === p1Id);
            const p2 = players.find((p) => p.id === p2Id);
            if (!p1 || !p2) continue;
            const ts = new Date().toISOString();
            entries.push(playerToEntry(p1, "dubbel", ts, { pairWith: p2.name }));
            entries.push(playerToEntry(p2, "dubbel", ts + "-2", { pairWith: p1.name }));
        }
        // Lag
        for (const team of regTeams) {
            if (team.playerIds.length === 0) continue;
            const ts = new Date().toISOString();
            team.playerIds.forEach((pid, i) => {
                const p = players.find((pl) => pl.id === pid);
                if (p) entries.push(playerToEntry(p, "lag", ts + `-${i}`, { teamId: team.name }));
            });
        }

        // Ensure all entries carry the exact clubName so DELETE/INSERT match
        const normalizedEntries = entries.map((e) => ({ ...e, club: clubName ?? "" }));

        setRegStatus("saving");

        // Delete existing registrations for this club+competition before inserting new ones
        const { error: delError } = await supabase
            .from('registrations')
            .delete()
            .eq('competition_id', selectedComp)
            .ilike('club', clubName ?? "");
        if (delError) {
            setRegStatus("error");
            setTimeout(() => setRegStatus("idle"), 6000);
            return;
        }

        const results = await Promise.all(
            normalizedEntries.map((r) => supabase.from('registrations').insert(regEntryToRow(r)))
        );
        const failed = results.find((r) => r.error);
        if (failed?.error) {
            setRegStatus("error");
            setTimeout(() => setRegStatus("idle"), 6000);
            return;
        }

        // Refresh "my registrations" list
        const { data: fresh } = await supabase
            .from('registrations')
            .select('*')
            .eq('competition_id', selectedComp)
            .eq('club', clubName)
            .order('created_at');
        setMyRegs((fresh ?? []).map(rowToRegEntry));

        setRegStatus("sent");
        setSelectedPlayers([]);
        setMixPairs([]); setMixP1(""); setMixP2("");
        setRegDubbel([]); setRegDubbelP1(""); setRegDubbelP2("");
        setRegTeams([]);
        setTimeout(() => setRegStatus("idle"), 4000);
    }

    const catOptions: { value: AgeCategory; label: string }[] = [
        { value: "herr", label: t.reg_mr }, { value: "dam", label: t.reg_mrs },
        { value: "junior", label: t.reg_junior }, { value: "minior", label: t.reg_minior },
    ];

    return (
        <main className="public-page">
            <header className="site-header">
                <Link className="brand" to="/" aria-label="HSC home">
                    <span className="brand-mark">HSC</span>
                    <span>{t.brand_subtitle}</span>
                </Link>
                <a className="svhkf-logo-link" href="https://www.svhkf.se/" target="_blank" rel="noopener noreferrer">
                    <img className="svhkf-logo" src="/svhkf-logo.png" alt="Sv HKF" />
                </a>
                <div className="club-header-right">
                    <span className="club-session-chip">{clubName}</span>
                    <button className="secondary-action club-logout-btn" type="button" onClick={handleLogout}>
                        {t.club_logout}
                    </button>
                    <LangSelect />
                </div>
            </header>

            <div className="club-shell">
                <div className="club-intro">
                    <p className="eyebrow">{t.club_eyebrow}</p>
                    <h1>{clubName}</h1>
                    <p>{t.club_desc}</p>
                </div>

                {syncError && (
                    <p style={{ color: "var(--color-error, red)", marginBottom: "0.75rem", fontSize: "0.875rem" }}>
                        ⚠ GitHub sync failed: {syncError}
                    </p>
                )}

                {/* ── Tabs ── */}
                <div className="club-tabs" role="tablist">
                    <button className={tab === "players" ? "club-tab active" : "club-tab"}
                        type="button" role="tab" aria-selected={tab === "players"}
                        onClick={() => setTab("players")}>
                        <Users size={15} aria-hidden="true" />
                        <span className="tab-label">{t.club_tab_players}</span>
                        <span className="club-tab-count">{players.length}</span>
                    </button>
                    <button className={tab === "competition" ? "club-tab active" : "club-tab"}
                        type="button" role="tab" aria-selected={tab === "competition"}
                        onClick={() => setTab("competition")}>
                        <ClipboardList size={15} aria-hidden="true" />
                        <span className="tab-label">{t.club_tab_competition}</span>
                    </button>
                    <button className={tab === "our" ? "club-tab active" : "club-tab"}
                        type="button" role="tab" aria-selected={tab === "our"}
                        onClick={() => setTab("our")}>
                        <Trophy size={15} aria-hidden="true" />
                        <span className="tab-label">{t.club_tab_our}</span>
                    </button>
                    <button className={tab === "settings" ? "club-tab active" : "club-tab"}
                        type="button" role="tab" aria-selected={tab === "settings"}
                        onClick={() => setTab("settings")}>
                        <Settings size={15} aria-hidden="true" />
                        <span className="tab-label">{t.club_tab_settings}</span>
                    </button>
                </div>

                {/* ── Players tab ── */}
                {tab === "players" && (
                    <div className="club-players-section">
                        <div className="club-section-header">
                            <span className="success-pill">{players.length} {t.club_player_count}</span>
                            <button className="primary-action score-button" type="button"
                                onClick={() => { setShowAdd((v) => !v); setNewName(""); setNewClass(4); setNewCategory("herr"); }}>
                                <Plus size={16} aria-hidden="true" />
                                {t.club_add_player}
                            </button>
                        </div>

                        {showAdd && (
                            <form className="club-add-form" onSubmit={addPlayer}>
                                <div className="field-grid">
                                    <label>
                                        {t.players_col_name}
                                        <input type="text" required value={newName} placeholder={t.club_name_ph}
                                            onChange={(e) => setNewName(e.target.value)} />
                                    </label>
                                    <label>
                                        {t.players_col_class}
                                        <select value={newClass} onChange={(e) => setNewClass(Number(e.target.value) as ClassLevel)}>
                                            {[1,2,3,4].map((n) => <option key={n} value={n}>{t.sc_class_prefix} {n}</option>)}
                                        </select>
                                    </label>
                                    <label>
                                        {t.players_col_category}
                                        <select value={newCategory} onChange={(e) => setNewCategory(e.target.value as AgeCategory)}>
                                            {catOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                        </select>
                                    </label>
                                </div>
                                <div className="comp-form-actions">
                                    <button className="secondary-action score-button" type="button" onClick={() => setShowAdd(false)}>
                                        {t.players_cancel}
                                    </button>
                                    <button className="primary-action score-button" type="submit">
                                        {t.players_save}
                                    </button>
                                </div>
                            </form>
                        )}

                        {players.length === 0 ? (
                            <p className="club-empty">{t.club_no_players}</p>
                        ) : (
                            <div className="table-shell club-players-panel">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>{t.players_col_name}</th>
                                            <th>{t.players_col_class}</th>
                                            <th>{t.players_col_category}</th>
                                            <th></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {players.map((p) => (
                                            <tr key={p.id} className={p.pendingDelete ? "club-player-row--pending-delete" : ""}>
                                                <td><strong style={p.pendingDelete ? { textDecoration: "line-through", opacity: 0.5 } : {}}>{p.name}</strong></td>
                                                <td>{t.sc_class_prefix} {p.classLevel}</td>
                                                <td>{ageCatLabel(p.ageCategory, t)}</td>
                                                <td className="club-player-actions">
                                                    {p.pendingDelete ? (
                                                        <span className="pending-delete-label">
                                                            {lang === "sv" ? "Väntar på admin…" : "Awaiting admin…"}
                                                        </span>
                                                    ) : (
                                                        <>
                                                            <button type="button" className="secondary-action"
                                                                aria-label={`${t.players_edit_btn} ${p.name}`}
                                                                onClick={() => setEditPlayer({ ...p })}>
                                                                <Pencil size={14} aria-hidden="true" />
                                                                <span className="btn-label">{t.players_edit_btn}</span>
                                                            </button>
                                                            <button type="button" className="comp-delete-btn"
                                                                aria-label={`${t.comps_delete} ${p.name}`}
                                                                onClick={() => deletePlayer(p.id)}>
                                                                <Trash2 size={14} />
                                                            </button>
                                                        </>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                )}

                {/* ── Competition registration tab ── */}
                {tab === "competition" && (
                    <div className="club-comp-section">
                        {competitions.length === 0 ? (
                            <p className="club-empty">{t.club_no_comp}</p>
                        ) : (
                            <form className="club-comp-form" onSubmit={submitRegistration}>
                                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.5rem" }}>
                                    <p className="club-comp-pick-label" style={{ margin: 0 }}>{t.club_choose_comp}</p>
                                    {selectedComp && (
                                        <button type="button" className="secondary-action"
                                            style={{ padding: "2px 10px", fontSize: "0.8rem" }}
                                            onClick={() => { setSelectedComp(""); setSelectedPlayers([]); setRegStatus("idle"); setMixPairs([]); setMixP1(""); setMixP2(""); setRegTab("individual"); setRegTeams([]); setRegDubbel([]); setRegDubbelP1(""); setRegDubbelP2(""); }}>
                                            <ArrowLeft size={13} aria-hidden="true" style={{ verticalAlign: "middle", marginRight: 3 }} />
                                            {lang === "sv" ? "Byt tävling" : "Change"}
                                        </button>
                                    )}
                                </div>
                                <div className="club-comp-grid">
                                    {competitions.filter((c) => !selectedComp || c.id === selectedComp).map((c) => {
                                        const d = new Date(c.date + "T12:00:00");
                                        const day = d.getDate();
                                        const mon = d.toLocaleString("sv-SE", { month: "short" }).toUpperCase();
                                        const year = d.getFullYear();
                                        const active = selectedComp === c.id;
                                        return (
                                            <button key={c.id} type="button"
                                                className={active ? "club-comp-card active" : "club-comp-card"}
                                                onClick={() => { setSelectedComp(c.id); setSelectedPlayers([]); setRegStatus("idle"); setMixPairs([]); setMixP1(""); setMixP2(""); setRegTab("individual"); setRegTeams([]); setRegDubbel([]); setRegDubbelP1(""); setRegDubbelP2(""); }}
                                                aria-pressed={active}>
                                                <span className="club-comp-date-badge">
                                                    <span>{mon}</span>
                                                    <strong>{day}</strong>
                                                    <span>{year}</span>
                                                </span>
                                                <span className="club-comp-info">
                                                    <strong>{c.name}</strong>
                                                    {c.location && <span>{c.location}</span>}
                                                    {c.organizer && <span>{c.organizer}</span>}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>

                                {selectedComp && (
                                    <>
                                        {/* Sub-tabs — filtered by the competition's configured disciplines */}
                                        {(() => {
                                            const cd = competitions.find((c) => c.id === selectedComp)?.disciplines ?? [];
                                            const ok = (ids: string[]) => cd.length === 0 || ids.some((d) => cd.includes(d));
                                            const indDiscs = ["klass","individual-rank","mr","mrs","junior","minions"];
                                            const tabs = [
                                                { id: "individual" as const, sv: "Individuell", en: "Individual", show: ok(indDiscs) },
                                                { id: "lag"        as const, sv: "Lag",         en: "Team",       show: ok(["team"]) },
                                                { id: "mix"        as const, sv: "Mix",         en: "Mix",        show: ok(["mixed"]) },
                                                { id: "dubbel"     as const, sv: "Dubbel",      en: "Doubles",    show: ok(["dubbel","mr-double","mrs-double"]) },
                                                { id: "junior"     as const, sv: "Junior",      en: "Junior",     show: ok(["junior"]) },
                                                { id: "minior"     as const, sv: "Minior",      en: "Minior",     show: ok(["minions"]) },
                                            ].filter((t) => t.show);
                                            return (
                                                <div className="club-tab-bar" style={{ marginTop: "1rem", marginBottom: "0.75rem" }}>
                                                    {tabs.map((rt) => (
                                                        <button key={rt.id} type="button"
                                                            className={regTab === rt.id ? "club-tab active" : "club-tab"}
                                                            onClick={() => setRegTab(rt.id)}>
                                                            {lang === "sv" ? rt.sv : rt.en}
                                                            {rt.id === "individual" && selectedPlayers.length > 0 && <span className="club-tab-count">{selectedPlayers.length}</span>}
                                                            {rt.id === "lag"        && regTeams.length > 0           && <span className="club-tab-count">{regTeams.length}</span>}
                                                            {rt.id === "mix"        && mixPairs.length > 0            && <span className="club-tab-count">{mixPairs.length}</span>}
                                                            {rt.id === "dubbel"     && regDubbel.length > 0           && <span className="club-tab-count">{regDubbel.length}</span>}
                                                        </button>
                                                    ))}
                                                </div>
                                            );
                                        })()}

                                        {/* ── Individuell ── */}
                                        {regTab === "individual" && (
                                            players.length === 0 ? (
                                                <p className="club-empty">{t.club_no_players}</p>
                                            ) : (
                                                <div className="club-player-pick-grid">
                                                    {players.map((p) => {
                                                        const checked = selectedPlayers.includes(p.id);
                                                        return (
                                                            <button key={p.id} type="button"
                                                                className={checked ? "club-player-pick active" : "club-player-pick"}
                                                                onClick={() => toggleRegPlayer(p.id)}
                                                                aria-pressed={checked}>
                                                                <strong>{p.name}</strong>
                                                                <span>{t.sc_class_prefix} {p.classLevel} · {ageCatLabel(p.ageCategory, t)}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )
                                        )}

                                        {/* ── Lag ── */}
                                        {regTab === "lag" && (
                                            <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                                                {regTeams.map((team, ti) => (
                                                    <div key={team.id} style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "0.75rem" }}>
                                                        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", marginBottom: "0.5rem" }}>
                                                            <input value={team.name}
                                                                style={{ flex: 1, fontWeight: 600 }}
                                                                onChange={(e) => setRegTeams((cur) => cur.map((t, i) => i === ti ? { ...t, name: e.target.value } : t))} />
                                                            <button type="button" className="team-slot-remove"
                                                                onClick={() => setRegTeams((cur) => cur.filter((_, i) => i !== ti))}>×</button>
                                                        </div>
                                                        <div className="club-player-pick-grid">
                                                            {players.map((p) => {
                                                                const inThisTeam = team.playerIds.includes(p.id);
                                                                const inOther    = regTeams.some((t, i) => i !== ti && t.playerIds.includes(p.id));
                                                                const teamFull   = team.playerIds.length >= 4 && !inThisTeam;
                                                                return (
                                                                    <button key={p.id} type="button"
                                                                        className={inThisTeam ? "club-player-pick active" : "club-player-pick"}
                                                                        style={{ opacity: (inOther || teamFull) ? 0.35 : 1 }}
                                                                        disabled={inOther || teamFull}
                                                                        onClick={() => setRegTeams((cur) => cur.map((t, i) => i !== ti ? t : {
                                                                            ...t, playerIds: inThisTeam
                                                                                ? t.playerIds.filter((id) => id !== p.id)
                                                                                : t.playerIds.length < 4 ? [...t.playerIds, p.id] : t.playerIds,
                                                                        }))}>
                                                                        <strong>{p.name}</strong>
                                                                        <span>{t.sc_class_prefix} {p.classLevel}</span>
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                        <p style={{ fontSize: "0.8rem", color: team.playerIds.length === 4 ? "var(--color-success, #22c55e)" : "var(--muted)", margin: "0.4rem 0 0" }}>
                                                            {team.playerIds.length} / 4 {lang === "sv" ? "spelare" : "players"}
                                                            {team.playerIds.length === 4 && (lang === "sv" ? " — laget är fullt" : " — team is full")}
                                                        </p>
                                                    </div>
                                                ))}
                                                <button type="button" className="secondary-action score-button"
                                                    onClick={() => setRegTeams((cur) => [...cur, { id: String(Date.now()), name: `${lang === "sv" ? "Lag" : "Team"} ${cur.length + 1}`, playerIds: [] }])}>
                                                    + {lang === "sv" ? "Lägg till lag" : "Add team"}
                                                </button>
                                            </div>
                                        )}

                                        {/* ── Mix dubbel ── */}
                                        {regTab === "mix" && (
                                            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                                                {mixPairs.map(({ p1Id, p2Id }, i) => {
                                                    const p1 = players.find((p) => p.id === p1Id);
                                                    const p2 = players.find((p) => p.id === p2Id);
                                                    return (
                                                        <div key={i} className="mix-pair-row">
                                                            <span>{p1?.name}</span>
                                                            <span className="mix-pair-sep">+</span>
                                                            <span>{p2?.name}</span>
                                                            <button type="button" className="team-slot-remove"
                                                                onClick={() => setMixPairs((cur) => cur.filter((_, j) => j !== i))}>×</button>
                                                        </div>
                                                    );
                                                })}
                                                <div className="mix-pair-builder">
                                                    <select value={mixP1} onChange={(e) => setMixP1(e.target.value)}>
                                                        <option value="">{lang === "sv" ? "— Välj herr/junior" : "— Pick male/junior"}</option>
                                                        {players.filter((p) => p.ageCategory !== "dam").map((p) => (
                                                            <option key={p.id} value={p.id} disabled={p.id === mixP2}>{p.name}</option>
                                                        ))}
                                                    </select>
                                                    <span className="mix-pair-sep">+</span>
                                                    <select value={mixP2} onChange={(e) => setMixP2(e.target.value)}>
                                                        <option value="">{lang === "sv" ? "— Välj dam" : "— Pick female"}</option>
                                                        {players.filter((p) => p.ageCategory === "dam").map((p) => (
                                                            <option key={p.id} value={p.id} disabled={p.id === mixP1}>{p.name}</option>
                                                        ))}
                                                    </select>
                                                    <button type="button" className="secondary-action score-button"
                                                        disabled={!mixP1 || !mixP2}
                                                        onClick={() => { setMixPairs((cur) => [...cur, { p1Id: mixP1, p2Id: mixP2 }]); setMixP1(""); setMixP2(""); }}>
                                                        + {lang === "sv" ? "Lägg till par" : "Add pair"}
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {/* ── Dubbel ── */}
                                        {regTab === "dubbel" && (
                                            <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
                                                {regDubbel.map(({ p1Id, p2Id }, i) => {
                                                    const p1 = players.find((p) => p.id === p1Id);
                                                    const p2 = players.find((p) => p.id === p2Id);
                                                    return (
                                                        <div key={i} className="mix-pair-row">
                                                            <span>{p1?.name}</span>
                                                            <span className="mix-pair-sep">+</span>
                                                            <span>{p2?.name}</span>
                                                            <button type="button" className="team-slot-remove"
                                                                onClick={() => setRegDubbel((cur) => cur.filter((_, j) => j !== i))}>×</button>
                                                        </div>
                                                    );
                                                })}
                                                <div className="mix-pair-builder">
                                                    <select value={regDubbelP1} onChange={(e) => setRegDubbelP1(e.target.value)}>
                                                        <option value="">{lang === "sv" ? "— Välj spelare 1" : "— Pick player 1"}</option>
                                                        {players.map((p) => (
                                                            <option key={p.id} value={p.id} disabled={p.id === regDubbelP2}>{p.name} · {ageCatLabel(p.ageCategory, t)}</option>
                                                        ))}
                                                    </select>
                                                    <span className="mix-pair-sep">+</span>
                                                    <select value={regDubbelP2} onChange={(e) => setRegDubbelP2(e.target.value)}>
                                                        <option value="">{lang === "sv" ? "— Välj spelare 2" : "— Pick player 2"}</option>
                                                        {players.map((p) => (
                                                            <option key={p.id} value={p.id} disabled={p.id === regDubbelP1}>{p.name} · {ageCatLabel(p.ageCategory, t)}</option>
                                                        ))}
                                                    </select>
                                                    <button type="button" className="secondary-action score-button"
                                                        disabled={!regDubbelP1 || !regDubbelP2 || regDubbelP1 === regDubbelP2}
                                                        onClick={() => { setRegDubbel((cur) => [...cur, { p1Id: regDubbelP1, p2Id: regDubbelP2 }]); setRegDubbelP1(""); setRegDubbelP2(""); }}>
                                                        + {lang === "sv" ? "Lägg till par" : "Add pair"}
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        {/* ── Junior ── */}
                                        {regTab === "junior" && (
                                            players.filter((p) => p.ageCategory === "junior").length === 0 ? (
                                                <p className="club-empty">{lang === "sv" ? "Inga juniorer i klubben." : "No junior players in the club."}</p>
                                            ) : (
                                                <div className="club-player-pick-grid">
                                                    {players.filter((p) => p.ageCategory === "junior").map((p) => {
                                                        const checked = selectedPlayers.includes(p.id);
                                                        return (
                                                            <button key={p.id} type="button"
                                                                className={checked ? "club-player-pick active" : "club-player-pick"}
                                                                onClick={() => toggleRegPlayer(p.id)}
                                                                aria-pressed={checked}>
                                                                <strong>{p.name}</strong>
                                                                <span>{t.sc_class_prefix} {p.classLevel}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )
                                        )}

                                        {/* ── Minior ── */}
                                        {regTab === "minior" && (
                                            players.filter((p) => p.ageCategory === "minior").length === 0 ? (
                                                <p className="club-empty">{lang === "sv" ? "Inga minorer i klubben." : "No minior players in the club."}</p>
                                            ) : (
                                                <div className="club-player-pick-grid">
                                                    {players.filter((p) => p.ageCategory === "minior").map((p) => {
                                                        const checked = selectedPlayers.includes(p.id);
                                                        return (
                                                            <button key={p.id} type="button"
                                                                className={checked ? "club-player-pick active" : "club-player-pick"}
                                                                onClick={() => toggleRegPlayer(p.id)}
                                                                aria-pressed={checked}>
                                                                <strong>{p.name}</strong>
                                                                <span>{t.sc_class_prefix} {p.classLevel}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            )
                                        )}

                                        <div className="comp-form-actions" style={{ marginTop: "1.25rem" }}>
                                            <button className="primary-action score-button" type="submit"
                                                disabled={regStatus === "saving" || (selectedPlayers.length === 0 && mixPairs.length === 0 && regDubbel.length === 0 && !regTeams.some((t) => t.playerIds.length > 0))}>
                                                <Send size={16} aria-hidden="true" />
                                                {regStatus === "saving" ? (lang === "sv" ? "Skickar…" : "Sending…") : t.club_submit_reg}
                                            </button>
                                        </div>
                                        {regStatus === "sent" && (
                                            <p className="form-message">{t.club_reg_sent}</p>
                                        )}
                                        {regStatus === "error" && (
                                            <p className="form-message" style={{ color: "var(--color-error, red)" }}>
                                                {lang === "sv" ? "⚠ Kunde inte skicka anmälan. Försök igen." : "⚠ Could not submit registration. Please try again."}
                                            </p>
                                        )}

                                        {myRegs.length > 0 && (
                                            <div style={{ marginTop: "1.25rem", borderTop: "1px solid var(--line)", paddingTop: "1rem" }}>
                                                <p style={{ margin: "0 0 0.5rem", fontSize: "0.85rem", fontWeight: 600 }}>
                                                    {lang === "sv" ? "Redan anmälda:" : "Already registered:"}
                                                </p>
                                                <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                                                    {myRegs.filter((r) => !PAIR_CATS.includes(r.category)).map((r) => (
                                                        <li key={r.id ?? r.createdAt} style={{ fontSize: "0.85rem", display: "flex", gap: "0.5rem", alignItems: "center" }}>
                                                            <span>{r.firstName} {r.lastName}</span>
                                                            <span style={{ color: "var(--muted)", fontSize: "0.75rem" }}>Klass {r.category} · {r.title}</span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}
                                    </>
                                )}
                            </form>
                        )}
                    </div>
                )}

                {/* ── Our competition tab (merged incoming + own) ── */}
                {tab === "our" && (
                    <div>
                        <CompSetup clubName={clubName} />
                        <div className="club-comp-section">
                            <div className="club-section-header">
                                <div>
                                    <p className="eyebrow">{t.club_incoming_eyebrow}</p>
                                    <p style={{ margin: 0, fontSize: "0.9rem", color: "var(--muted)" }}>{t.club_incoming_desc}</p>
                                </div>
                            </div>
                            <IncomingRegistrations clubName={clubName} />
                        </div>
                        <hr style={{ margin: "1.5rem 0", border: "none", borderTop: "1px solid var(--line)" }} />
                        <OwnCompetition clubName={clubName} />
                    </div>
                )}

                {/* ── Settings tab ── */}
                {tab === "settings" && (
                    <div className="club-comp-section">
                        <ClubProfileSettings clubName={clubName} />
                        <ClubSettings clubName={clubName} />
                    </div>
                )}
            </div>

            {/* ── Edit modal ── */}
            {editPlayer && (
                <div className="modal-overlay">
                    <div className="modal-card">
                        <h2>{t.players_edit_btn} — {editPlayer.name}</h2>
                        <label>{t.players_label_name}</label>
                        <input value={editPlayer.name}
                            onChange={(e) => setEditPlayer({ ...editPlayer, name: e.target.value })} />
                        <label>{t.players_label_club}</label>
                        <select value={editPlayer.club}
                            onChange={(e) => setEditPlayer({ ...editPlayer, club: e.target.value })}>
                            {knownClubs.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                        <label>{t.players_label_class}</label>
                        <select value={editPlayer.classLevel}
                            onChange={(e) => setEditPlayer({ ...editPlayer, classLevel: Number(e.target.value) as ClassLevel })}>
                            {[1,2,3,4].map((n) => <option key={n} value={n}>{t.sc_class_prefix} {n}</option>)}
                        </select>
                        <label>{t.players_label_category}</label>
                        <select value={editPlayer.ageCategory}
                            onChange={(e) => setEditPlayer({ ...editPlayer, ageCategory: e.target.value as AgeCategory })}>
                            {catOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </select>
                        <div className="modal-buttons">
                            <button className="primary-action" onClick={saveEdit}>{t.players_save}</button>
                            <button className="secondary-action" onClick={() => setEditPlayer(null)}>{t.players_cancel}</button>
                        </div>
                    </div>
                </div>
            )}

            <footer className="site-footer">
                <div className="site-footer-inner">
                    <span className="site-footer-copy">
                        © {new Date().getFullYear()} hscontest.se. All rights reserved.
                    </span>
                    <span className="site-footer-pipe" aria-hidden="true">|</span>
                    <Link className="site-footer-link" to="/privacy">{t.footer_privacy}</Link>
                    <span className="site-footer-pipe" aria-hidden="true">|</span>
                    <Link className="site-footer-link" to="/club-apply">{t.apply_link}</Link>
                    <span className="site-footer-pipe" aria-hidden="true">|</span>
                    <span className="site-footer-dev">Designed and developed by Patrik Axelsson.</span>
                </div>
            </footer>
        </main>
    );
}
