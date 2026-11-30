import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { useAccess } from "@/hooks/useAccess";
import UsersAdmin from "@/components/settings/UsersAdmin";
import { getThemeChoice, setThemeChoice, type ThemeChoice } from "@/lib/theme";
import { PROFILES } from "@/lib/access";

/** Aperçu miniature d'un thème (bandeaux gris sur fond clair, sombre ou partagé). */
function ThemePreview({ kind }: { readonly kind: ThemeChoice }) {
  const bars = (tone: string) => (
    <div className="space-y-2 p-3">
      <div className={`h-1.5 rounded-full ${tone}`} />
      <div className={`h-1.5 rounded-full ${tone}`} />
      <div className={`h-1.5 rounded-full ${tone}`} />
    </div>
  );
  if (kind === "system") {
    return (
      <div className="grid grid-cols-2 rounded-lg overflow-hidden h-[70px] ring-1 ring-border">
        <div className="bg-slate-100">{bars("bg-slate-300")}</div>
        <div className="bg-slate-900">{bars("bg-slate-600")}</div>
      </div>
    );
  }
  return <div className={`rounded-lg h-[70px] ring-1 ring-border ${kind === "dark" ? "bg-slate-900" : "bg-slate-100"}`}>{bars(kind === "dark" ? "bg-slate-600" : "bg-slate-300")}</div>;
}

const THEMES: { key: ThemeChoice; label: string; icon: string; sub?: string }[] = [
  { key: "light", label: "Clair", icon: "☀️" },
  { key: "dark", label: "Sombre", icon: "🌙" },
  { key: "system", label: "Système", icon: "💻", sub: "suit le réglage de l'ordinateur" },
];

/** Ligne d'une rubrique : libellé et précision à gauche, valeur ou action à droite. */
function Row({ label, hint, children }: { readonly label: string; readonly hint?: React.ReactNode; readonly children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-4 border-b border-border last:border-0">
      <div className="min-w-0">
        <div className="text-sm font-medium text-foreground">{label}</div>
        {hint && <div className="text-xs text-muted-foreground mt-0.5 break-all">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

type SectionKey = "compte" | "apparence" | "utilisateurs";
const SECTIONS: { key: SectionKey; label: string; icon: string; title: string; sub: string; rssi?: boolean }[] = [
  { key: "compte", label: "Mon compte", icon: "👤", title: "Mon compte", sub: "Vos droits sont attribués par le RSSI." },
  { key: "apparence", label: "Apparence", icon: "🎨", title: "Apparence", sub: "Choix mémorisé sur ce poste." },
  { key: "utilisateurs", label: "Utilisateurs et profils", icon: "👥", title: "Utilisateurs et profils", sub: "Attribuez un profil à chaque compte : il détermine les onglets visibles et le droit de modifier. Un nouveau compte n'a accès à rien tant qu'il n'a pas de profil.", rssi: true },
];

export default function Settings() {
  const { user } = useAuth();
  const { role, label, canEdit } = useAccess();
  const [theme, setTheme] = useState<ThemeChoice>(getThemeChoice);
  const choose = (t: ThemeChoice) => { setTheme(t); setThemeChoice(t); };
  // Rubrique choisie, gardée dans l'adresse (?rubrique=…) : lien direct et retour arrière du navigateur
  const [params, setParams] = useSearchParams();
  const sections = SECTIONS.filter((x) => !x.rssi || canEdit);
  const current = sections.find((x) => x.key === params.get("rubrique")) ?? sections[0];

  return (
    <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-6 items-start max-w-6xl">
      <nav className="kpi-card p-3" aria-label="Rubriques des paramètres">
        <h1 className="text-xl font-bold text-foreground px-3 pt-2 pb-3">Paramètres</h1>
        <ul className="space-y-1">
          {sections.map((x) => {
            const active = x.key === current.key;
            return (
              <li key={x.key}>
                <button
                  type="button"
                  onClick={() => setParams({ rubrique: x.key }, { replace: true })}
                  aria-current={active ? "page" : undefined}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm text-left transition-colors ${active ? "bg-primary/10 text-primary font-semibold" : "text-foreground hover:bg-muted"}`}
                >
                  <span aria-hidden="true">{x.icon}</span> {x.label}
                </button>
              </li>
            );
          })}
        </ul>
      </nav>

      <section className="kpi-card p-6 space-y-2">
        <h2 className="text-lg font-semibold text-foreground">{current.title}</h2>
        <p className="text-sm text-muted-foreground pb-2">{current.sub}</p>

        {current.key === "compte" && (
          <div>
            {!role && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 my-2 text-sm">
                <b className="text-amber-600">Profil en attente.</b> <span className="text-muted-foreground">Demandez au RSSI de vous en attribuer un pour accéder au tableau de bord.</span>
              </div>
            )}
            <Row label="Adresse e-mail" hint={user?.email ?? "—"} />
            <Row label="Rôle" hint={role ? PROFILES.find((p) => p.key === role)?.description : "Aucun accès tant qu'un profil n'est pas attribué."}>
              <span className={`text-xs font-semibold px-3 py-1 rounded-full ${role ? "bg-primary/10 text-primary" : "bg-amber-500/10 text-amber-600"}`}>{label}</span>
            </Row>
            <Row label="Mot de passe">
              <Link to="/change-password" className="inline-flex items-center gap-2 text-sm font-medium px-4 py-2 rounded-lg border border-border hover:bg-muted">
                <span aria-hidden="true">🔑</span> Modifier le mot de passe
              </Link>
            </Row>
          </div>
        )}

        {current.key === "apparence" && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2" role="radiogroup" aria-label="Thème de l'interface">
            {THEMES.map((t) => {
              const active = theme === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => choose(t.key)}
                  className={`rounded-xl border-2 p-3 text-center transition-colors ${active ? "border-primary bg-primary/10" : "border-border hover:border-primary/40"}`}
                >
                  <ThemePreview kind={t.key} />
                  <div className={`mt-3 text-sm ${active ? "font-semibold text-primary" : "text-foreground"}`}><span aria-hidden="true">{t.icon}</span> {t.label}</div>
                  {t.sub && <div className="text-xs text-muted-foreground">{t.sub}</div>}
                </button>
              );
            })}
          </div>
        )}

        {current.key === "utilisateurs" && canEdit && <UsersAdmin />}
      </section>
    </div>
  );
}
