import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Minus, Search, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/context/AuthContext";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PROFILES, isProfile, type Profile } from "@/lib/access";

interface AppUser {
  id: string; email: string | null; first_name: string | null; last_name: string | null;
  role: string | null; created_at: string | null; last_sign_in_at: string | null;
}

// La table users n'est pas dans les types générés : appels RPC non typés
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase as any).rpc(name, args) as Promise<{ data: unknown; error: { message: string } | null }>;

/** Couleur de chaque profil (pastille, avatar). « none » : profil en attente. */
const TONE: Record<Profile | "none", { dot: string; avatar: string }> = {
  rssi: { dot: "bg-violet-500", avatar: "bg-violet-500/15 text-violet-600 dark:text-violet-300" },
  ssi: { dot: "bg-sky-500", avatar: "bg-sky-500/15 text-sky-600 dark:text-sky-300" },
  dsi: { dot: "bg-emerald-500", avatar: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300" },
  audit: { dot: "bg-indigo-400", avatar: "bg-indigo-400/15 text-indigo-600 dark:text-indigo-300" },
  none: { dot: "bg-amber-500", avatar: "bg-amber-500/15 text-amber-600 dark:text-amber-300" },
};
const NONE = "none";
type Filter = Profile | "none" | "all";

const profileOf = (u: AppUser): Profile | "none" => (isProfile(u.role) ? u.role : NONE);
const fullName = (u: AppUser) => [u.first_name, u.last_name].filter(Boolean).join(" ");

function initials(u: AppUser): string {
  if (u.first_name || u.last_name) return `${u.first_name?.[0] ?? ""}${u.last_name?.[0] ?? ""}`.toUpperCase();
  const parts = (u.email ?? "").split("@")[0].split(/[._-]+/).filter(Boolean);
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : (parts[0] ?? "?").slice(0, 2)).toUpperCase();
}

/** Dernière connexion en clair : « aujourd'hui », « il y a 3 jours », « jamais ». */
function lastSeen(iso: string | null): string {
  if (!iso) return "Jamais connecté";
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return "Connecté aujourd'hui";
  if (days === 1) return "Connecté hier";
  if (days < 30) return `Connecté il y a ${days} jours`;
  return `Connecté le ${new Date(iso).toLocaleDateString("fr-FR")}`;
}

/** Droits de chaque profil : ce que l'écran masque et que la base et les fonctions refusent. */
const RIGHTS: { label: string; who: Profile[] }[] = [
  { label: "Indicateurs SSI", who: ["rssi", "ssi", "audit"] },
  { label: "Outils et rapports", who: ["rssi", "ssi", "dsi"] },
  { label: "Saisie et import", who: ["rssi"] },
  { label: "Gestion des profils", who: ["rssi"] },
];

/** Ce que permet chaque profil, en un coup d'œil. */
function ProfilesGuide() {
  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold text-foreground">Ce que permet chaque profil</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {PROFILES.map((p) => (
          <div key={p.key} className="rounded-xl border border-border bg-muted/20 p-4 space-y-3">
            <div className="flex items-center gap-2">
              <span className={`w-2.5 h-2.5 rounded-full ${TONE[p.key].dot}`} aria-hidden="true" />
              <span className="text-sm font-semibold text-foreground">{p.label}</span>
            </div>
            <ul className="space-y-1.5">
              {RIGHTS.map((r) => {
                const ok = r.who.includes(p.key);
                return (
                  <li key={r.label} className={`flex items-center gap-2 text-xs ${ok ? "text-foreground" : "text-muted-foreground/70"}`}>
                    {ok ? <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-label="oui" /> : <Minus className="w-3.5 h-3.5 shrink-0" aria-label="non" />}
                    {r.label}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        <b className="font-medium">Indicateurs SSI</b> : Dashboard, politiques, PAS &amp; audits, sensibilisation, messagerie, risques.{" "}
        <b className="font-medium">Outils et rapports</b> : Monitoring SI (BitSight, Cortex XSIAM, Varonis, Qualys…) et Rapports. <b className="font-medium">Saisie et import</b> : ajout, modification, import de fichiers, suppression. Sans profil, un compte n&apos;a accès à rien.
      </p>
    </div>
  );
}

/** Compteur cliquable : filtre la liste sur un profil. */
function FilterChip({ label, count, tone, active, onClick }: {
  readonly label: string; readonly count: number; readonly tone?: string; readonly active: boolean; readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-left transition-all ${active ? "border-primary bg-primary/10 shadow-sm" : "border-border hover:border-primary/40 hover:bg-muted/50"}`}
    >
      {tone && <span className={`w-2 h-2 rounded-full ${tone}`} aria-hidden="true" />}
      <span className="text-sm text-muted-foreground">{label}</span>
      <span className="ml-1 text-base font-bold text-foreground tabular-nums">{count}</span>
    </button>
  );
}

/** Gestion des profils des utilisateurs (RSSI seulement ; vérifié aussi par la base). Le titre est donné par la page. */
export default function UsersAdmin() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const users = useQuery({
    queryKey: ["admin-users"],
    queryFn: async () => {
      const { data, error } = await rpc("admin_list_users");
      if (error) throw new Error(error.message);
      return (data ?? []) as AppUser[];
    },
  });
  const setRole = useMutation({
    mutationFn: async ({ id, role }: { id: string; role: Profile | null }) => {
      const { error } = await rpc("admin_set_role", { target: id, new_role: role });
      if (error) throw new Error(error.message);
    },
    onMutate: () => { setError(null); setSaved(null); },
    onSuccess: (_d, v) => { setSaved(v.id); setTimeout(() => setSaved((s) => (s === v.id ? null : s)), 2500); },
    onError: (e: Error) => setError(e.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["admin-users"] }),
  });

  const all = useMemo(() => users.data ?? [], [users.data]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: all.length };
    for (const u of all) c[profileOf(u)] = (c[profileOf(u)] ?? 0) + 1;
    return c;
  }, [all]);
  const q = search.trim().toLowerCase();
  const list = all.filter((u) => (filter === "all" || profileOf(u) === filter)
    && (!q || `${fullName(u)} ${u.email ?? ""}`.toLowerCase().includes(q)));

  if (users.isLoading) return <p className="flex items-center gap-2 text-sm text-muted-foreground py-8"><Loader2 className="w-4 h-4 animate-spin" /> Chargement des utilisateurs…</p>;
  if (users.error) return <p className="text-sm text-destructive py-4">{(users.error as Error).message}</p>;

  return (
    <div className="space-y-6 pt-2">
      <ProfilesGuide />

      {/* Compteurs, qui servent aussi de filtres */}
      <div className="flex flex-wrap gap-2">
        <FilterChip label="Tous" count={counts.all ?? 0} active={filter === "all"} onClick={() => setFilter("all")} />
        {PROFILES.map((p) => (
          <FilterChip key={p.key} label={p.label} count={counts[p.key] ?? 0} tone={TONE[p.key].dot} active={filter === p.key} onClick={() => setFilter(filter === p.key ? "all" : p.key)} />
        ))}
        {(counts.none ?? 0) > 0 && (
          <FilterChip label="En attente" count={counts.none} tone={TONE.none.dot} active={filter === "none"} onClick={() => setFilter(filter === "none" ? "all" : "none")} />
        )}
      </div>

      <div className="relative">
        <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input
          aria-label="Rechercher un utilisateur"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Rechercher un nom ou une adresse e-mail…"
          className="w-full pl-10 pr-3 py-2.5 text-sm rounded-xl border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
        />
      </div>

      {error && <p className="text-sm text-destructive rounded-lg bg-destructive/10 px-3 py-2">{error}</p>}

      <ul className="rounded-xl border border-border divide-y divide-border overflow-hidden">
        {list.map((u) => {
          const p = profileOf(u);
          const me = u.id === user?.id;
          return (
            <li key={u.id} className="flex flex-wrap items-center gap-4 px-4 py-3.5 bg-card hover:bg-muted/40 transition-colors">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${TONE[p].avatar}`} aria-hidden="true">{initials(u)}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground truncate">
                  {fullName(u) || u.email}
                  {me && <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-muted text-muted-foreground">Vous</span>}
                </div>
                <div className="text-xs text-muted-foreground truncate">{fullName(u) ? `${u.email} · ` : ""}{lastSeen(u.last_sign_in_at)}</div>
              </div>
              <div className="flex items-center gap-2">
                {saved === u.id && <span className="flex items-center gap-1 text-xs font-medium text-emerald-600"><Check className="w-3.5 h-3.5" /> Enregistré</span>}
                {setRole.isPending && setRole.variables?.id === u.id && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
                <Select
                  value={p}
                  disabled={setRole.isPending}
                  onValueChange={(v) => setRole.mutate({ id: u.id, role: isProfile(v) ? v : null })}
                >
                  <SelectTrigger aria-label={`Profil de ${u.email ?? "l'utilisateur"}`} className={`w-[190px] rounded-lg ${p === NONE ? "border-amber-500/60 text-amber-600" : ""}`}>
                    {/* Libellé seul dans le bouton (la liste affiche aussi la description) */}
                    <SelectValue>
                      <span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${TONE[p].dot}`} />{p === NONE ? "À attribuer" : PROFILES.find((x) => x.key === p)?.label}</span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent align="end" className="w-[300px]">
                    {PROFILES.map((x) => (
                      <SelectItem key={x.key} value={x.key} className="py-2 focus:bg-muted focus:text-foreground">
                        <span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${TONE[x.key].dot}`} />{x.label}</span>
                        <span className="block pl-4 text-xs text-muted-foreground whitespace-normal">{x.description}</span>
                      </SelectItem>
                    ))}
                    <SelectItem value={NONE} className="py-2 focus:bg-muted focus:text-foreground">
                      <span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${TONE.none.dot}`} />En attente</span>
                      <span className="block pl-4 text-xs text-muted-foreground">Aucun accès</span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </li>
          );
        })}
        {list.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted-foreground">Aucun utilisateur ne correspond.</li>}
      </ul>

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheck className="w-3.5 h-3.5" /> Au moins un compte doit garder le profil RSSI. Un changement s&apos;applique au prochain chargement de la page par l&apos;utilisateur.
      </p>
    </div>
  );
}
