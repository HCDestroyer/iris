"use client";

import { Boton } from "@iris/ui";
import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { volverOIr } from "@/lib/historial";

/**
 * «Atrás» del manual: vuelve a la pantalla de Iris desde donde se abrió (el botón «?»). Si el manual
 * se abrió directo (un enlace de fuera, sin una pantalla de Iris detrás), va a `volverA`: el inicio
 * del panel o la app de campo.
 */
export function BotonAtras({ volverA }: { volverA: string }) {
    const router = useRouter();
    return (
        <Boton
            variante="fantasma"
            tamano="lg"
            className="gap-1.5 px-3"
            onClick={() => volverOIr(() => router.back(), () => router.push(volverA))}
        >
            <ArrowLeft aria-hidden className="size-5" />
            Atrás
        </Boton>
    );
}
