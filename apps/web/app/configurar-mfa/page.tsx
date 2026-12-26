import { MarcaIris } from "@iris/ui";
import type { Metadata } from "next";
import { Suspense } from "react";
import { SelectorTema } from "@/componentes/selector-tema";
import { MfaObligatorio } from "./mfa-obligatorio";

export const metadata: Metadata = { title: "Activa la verificación en dos pasos" };

/**
 * Fuera del layout del panel: un administrador sin MFA, con «exigir MFA a los administradores»
 * encendido, solo puede configurarlo (la API responde 403 `mfa_requerido` a lo demás), así que
 * aquí no se lee nada más que `GET /yo` (ni menú ni empresas).
 */
export default function PaginaConfigurarMfa() {
    return (
        <div className="flex min-h-dvh flex-col">
            <header className="flex items-center justify-between px-4 py-4 sm:px-6">
                <MarcaIris />
                <SelectorTema />
            </header>
            <main className="flex flex-1 items-start justify-center px-4 pt-6 pb-16 sm:items-center sm:pt-0">
                <div className="grid w-full max-w-xl gap-4">
                    <Suspense>
                        <MfaObligatorio />
                    </Suspense>
                </div>
            </main>
            <footer className="px-4 pb-6 text-center text-xs text-muted-foreground">Iris · familia Horus</footer>
        </div>
    );
}
