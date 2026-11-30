import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Info, Loader2, Minus, Search, ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/context/AuthContext";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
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
const RIGHTS: { label: string; hint: string; who: Profile[] }[] = [
  { label: "Indicateurs SSI", hint: "Dashboard, politiques, PAS & audits, sensibilisation, messagerie, risques", who: ["rssi", "ssi", "audit"] },
  { label: "Outils et rapports", hint: "Monitoring SI (BitSight, Cortex XSIAM, Varonis, Qualys…) et Rapports", who: ["rssi", "ssi", "dsi"] },
  { label: "Saisie et import", hint: "Ajout, modification, import de fichiers, suppression", who: ["rssi"] },
  { label: "Gestion des profils", hint: "Attribution des profils aux comptes", who: ["rssi"] },
];

/** Tableau des droits par profil, dans une fenêtre. */
function ProfilesDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <button type="button" className="inline-flex items-center gap-2 h-10 px-3.5 text-sm font-medium rounded-lg border border-border bg-background hover:bg-muted whitespace-nowrap">
          <Info className="w-4 h-4 text-muted-foreground" /> Droits des profils
        </button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle>Droits des profils</DialogTitle>
          <DialogDescription>Ce que chaque profil peut voir et faire. Les mêmes règles sont appliquées par la base et par les fonctions, pas seulement par l&apos;écran. Sans profil, un compte n&apos;a accès à rien.</DialogDescription>
        </DialogHeader>
        <div className="rounded-xl border border-border overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-muted/40 text-xs text-muted-foreground">
                <th className="text-left font-medium px-4 py-3">Droit</th>
                {PROFILES.map((p) => (
                  <th key={p.key} className="font-medium px-3 py-3 text-center whitespace-nowrap">
                    <span className="inline-flex items-center gap-1.5"><span className={`w-2 h-2 rounded-full ${TONE[p.key].dot}`} />{p.label}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {RIGHTS.map((r) => (
                <tr key={r.label}>
                  <td className="px-4 py-3">
                    <div className="font-medium text-foreground">{r.label}</div>
                    <div className="text-xs text-muted-foreground">{r.hint}</div>
                  </td>
                  {PROFILES.map((p) => (
                    <td key={p.key} className="px-3 py-3 text-center">
                      {r.who.includes(p.key)
                        ? <Check className="w-4 h-4 text-emerald-600 inline" aria-label="oui" />
                        : <Minus className="w-4 h-4 text-muted-foreground/50 inline" aria-label="non" />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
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
    <div className="space-y-4 pt-2">
      {/* Barre d'outils : recherche, filtre par profil, droits des profils */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            aria-label="Rechercher un utilisateur"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher un nom ou une adresse e-mail…"
            className="w-full h-10 pl-10 pr-3 text-sm rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
        <Select value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <SelectTrigger aria-label="Filtrer par profil" className="w-[210px] h-10 rounded-lg">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value="all" className="focus:bg-muted focus:text-foreground">Tous les profils ({counts.all ?? 0})</SelectItem>
            {PROFILES.map((p) => (
              <SelectItem key={p.key} value={p.key} className="focus:bg-muted focus:text-foreground">
                <span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${TONE[p.key].dot}`} />{p.label} ({counts[p.key] ?? 0})</span>
              </SelectItem>
            ))}
            <SelectItem value={NONE} className="focus:bg-muted focus:text-foreground">
              <span className="flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${TONE.none.dot}`} />En attente ({counts.none ?? 0})</span>
            </SelectItem>
          </SelectContent>
        </Select>
        <ProfilesDialog />
      </div>

      {(counts.none ?? 0) > 0 && filter !== NONE && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-2.5 text-sm">
          <span className="text-amber-700 dark:text-amber-400">{counts.none} compte{counts.none > 1 ? "s attendent" : " attend"} un profil et n&apos;{counts.none > 1 ? "ont" : "a"} accès à rien.</span>
          <button type="button" onClick={() => setFilter(NONE)} className="text-sm font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap">Afficher</button>
        </div>
      )}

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
