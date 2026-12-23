// La hora para los textos que cambian solos («hace 5 min», de qué día es la ruta): se vuelve a leer
// cada tanto, nunca en medio de un dibujado.
import { useEffect, useState } from "react";

export function useAhora(cadaMs: number): number {
    const [ahora, setAhora] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setAhora(Date.now()), cadaMs);
        return () => clearInterval(t);
    }, [cadaMs]);
    return ahora;
}
