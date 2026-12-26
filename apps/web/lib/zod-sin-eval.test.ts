import { z } from "zod";
import { describe, expect, it } from "vitest";
import "./zod-sin-eval";

describe("Zod sin eval (CSP sin 'unsafe-eval')", () => {
    it("jitless encendido y la validación sigue funcionando", () => {
        expect(z.config().jitless).toBe(true);
        const esquema = z.object({ correo: z.email(), edad: z.number().int().min(0) });
        expect(esquema.safeParse({ correo: "ana@iris.test", edad: 3 }).success).toBe(true);
        expect(esquema.safeParse({ correo: "x", edad: -1 }).success).toBe(false);
    });
});
