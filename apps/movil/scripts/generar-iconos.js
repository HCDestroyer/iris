// Genera el ícono, el ícono adaptable (con su monocromo), el splash y el ícono de notificación de la app
// (`apps/movil/assets/`) desde el logo de la marca (`docs/marca/logo-mark.svg`: los tres arcos
// blancos sobre el degradado). Los PNG se commitean; este script solo hace falta si cambia el logo.
//
//   node apps/movil/scripts/generar-iconos.js
//
// Rasteriza con `sharp` (librsvg), que ya está en el monorepo como dependencia de Next (apps/web):
// no agrega dependencias a la app. Hace falta `pnpm install` en la raíz.
//
// Geometría (en unidades del logo, viewBox 32×32): los arcos ocupan x 4,7–27,3 y y 10,7–23,3 con
// el grosor del trazo. El degradado es el de la marca con blanco encima (`--iris-gradiente-texto`:
// #4F46E5 → #4338CA → #0E7490, 4,5:1 con el blanco en todo el recorrido), igual que `LogoIris` de
// `src/componentes`. Ningún teal.
//
// Salidas:
//   icon.png                   1024×1024, degradado a sangre con los arcos, sin canal alfa (Android
//                              antiguo e iOS: el sistema le pone su máscara, así que no lleva esquinas).
//   adaptive-icon.png          primer plano del ícono adaptable: solo los arcos, fondo transparente.
//                              El lienzo son 108 dp; los arcos van a la escala del logo sobre los
//                              72 dp visibles y caben en el círculo seguro de 66 dp (radio 29 dp < 33 dp).
//                              También es el monocromo de los íconos temáticos de Android 13
//                              (`monochromeImage`): el sistema solo usa el alfa y lo tiñe.
//   adaptive-icon-fondo.png    fondo del ícono adaptable: el degradado (se ve igual en círculo y cuadrado).
//   splash-icon.png            pantalla de inicio (plugin `plugins/splash-android.js`): el logo completo
//                              (cuadro redondeado con degradado) a la mitad del lienzo, transparente
//                              alrededor, sobre el lienzo claro #F4F6FB y oscuro #0B0F1A. Va en
//                              drawable-xxxhdpi (256 dp, logo de 128 dp); en Android 12+ el sistema lo
//                              recorta a un círculo del 66 % y el cuadro (radio 0,59 del lado) cabe entero.
//   notificacion.png           96×96 (24 dp en xxxhdpi), arcos blancos opacos sobre transparente:
//                              la barra de estado de Android solo usa el canal alfa.
const fs = require("node:fs");
const path = require("node:path");

const raiz = path.resolve(__dirname, "../../..");
const next = require.resolve("next/package.json", { paths: [path.join(raiz, "apps/web")] });
const sharp = require(require.resolve("sharp", { paths: [next] }));

const salida = path.resolve(__dirname, "../assets");
const logo = fs.readFileSync(path.join(raiz, "docs/marca/logo-mark.svg"), "utf8");
if (!logo.includes('d="M6 22a10 10 0 0 1 20 0"')) {
    throw new Error("docs/marca/logo-mark.svg cambió: revisa los arcos de este script antes de regenerar.");
}

const DEGRADADO = `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#4f46e5"/><stop offset="0.55" stop-color="#4338ca"/><stop offset="1" stop-color="#0e7490"/>
</linearGradient>`;

/** Los tres arcos del logo (unidades de 32), con la opacidad de cada uno o todos opacos. */
function arcos({ opacos = false } = {}) {
    const op = (v) => (opacos ? "" : ` stroke-opacity="${v}"`);
    return `<g fill="none" stroke="#fff" stroke-linecap="round" stroke-width="2.6">
    <path d="M6 22a10 10 0 0 1 20 0"/>
    <path d="M9.5 22a6.5 6.5 0 0 1 13 0"${op(0.7)}/>
    <path d="M13 22a3 3 0 0 1 6 0"${op(0.45)}/>
</g>`;
}

/** SVG de `lado` px con el contenido en unidades de 32 escalado a `escala` px y desplazado a (x, y). */
function lienzo(lado, contenido, { escala = lado / 32, x = 0, y = 0, defs = "" } = {}) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${lado}" height="${lado}" viewBox="0 0 ${lado} ${lado}">
<defs>${defs}</defs>
<g transform="translate(${x} ${y}) scale(${escala})">${contenido}</g>
</svg>`;
}

async function png(nombre, svg, { opaco = false } = {}) {
    let imagen = sharp(Buffer.from(svg), { density: 72 });
    if (opaco) imagen = imagen.removeAlpha();
    await imagen.png({ compressionLevel: 9 }).toFile(path.join(salida, nombre));
    console.log(`  ${nombre}`);
}

async function main() {
    fs.mkdirSync(salida, { recursive: true });
    const L = 1024;

    // Ícono a sangre: el degradado ocupa todo y los arcos a la escala del logo.
    await png("icon.png", lienzo(L, `<rect width="32" height="32" fill="url(#g)"/>${arcos()}`, { defs: DEGRADADO }), { opaco: true });

    // Adaptable: 108 dp de lienzo, el logo (32 u) sobre los 72 dp visibles.
    const escalaAdaptable = (L / 108) * (72 / 32);
    const margen = (L - 32 * escalaAdaptable) / 2;
    const adaptable = { escala: escalaAdaptable, x: margen, y: margen };
    await png("adaptive-icon.png", lienzo(L, arcos(), adaptable));
    await png("adaptive-icon-fondo.png", lienzo(L, `<rect width="32" height="32" fill="url(#g)"/>`, { defs: DEGRADADO }), { opaco: true });

    // Splash: el logo tal cual (cuadro redondeado) a la mitad del lienzo, transparente alrededor.
    await png("splash-icon.png", lienzo(L, `<rect width="32" height="32" rx="9" fill="url(#g)"/>${arcos()}`, { escala: L / 2 / 32, x: L / 4, y: L / 4, defs: DEGRADADO }));

    // Notificación: 96 px, los arcos (22,6 × 12,6 u) a 80 px de ancho, centrados.
    const N = 96;
    const escalaN = 80 / 22.6;
    const xN = N / 2 - 16 * escalaN;
    const yN = N / 2 - 17 * escalaN;
    await png("notificacion.png", lienzo(N, arcos({ opacos: true }), { escala: escalaN, x: xN, y: yN }));
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
