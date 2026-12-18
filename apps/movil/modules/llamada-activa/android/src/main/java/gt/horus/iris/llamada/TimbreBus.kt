package gt.horus.iris.llamada

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import java.lang.ref.WeakReference

// Lo que comparten la notificación, la actividad de la app y el módulo de JS sobre la llamada que suena:
// la llamada actual, lo que tocó el técnico (contestar o ver) y la pantalla sobre el bloqueo. JS lo lee
// con `timbrePendiente()` al abrirse (la app pudo arrancar desde la notificación) y escucha «timbre».
//
// Sobre la pantalla bloqueada (revisión de seguridad de #417): la app se muestra encima del bloqueo SOLO
// mientras suena un timbre vigente (`venceEn`) que el técnico tocó, o mientras JS dice que hay una llamada
// (`enLlamada`). Al pausarse sin llamada, al vencer el timbre o al terminar, se quita: la app nunca queda
// visible sobre el bloqueo sin la llamada.
object TimbreBus {
  @Volatile var actual: Timbre? = null
  @Volatile private var accion: String? = null
  @Volatile var silenciada: Boolean = false
  @Volatile var oyente: ((Map<String, Any?>) -> Unit)? = null
  /** JS: suena la entrante en pantalla o se habla una entrante. */
  @Volatile private var enLlamada: Boolean = false
  private var actividad: WeakReference<Activity>? = null
  private val principal = Handler(Looper.getMainLooper())

  private fun vigente(): Boolean {
    val t = actual ?: return false
    return t.venceEn > System.currentTimeMillis()
  }

  /** Lo que corresponde ahora: encima del bloqueo solo con llamada o con un timbre vigente tocado. */
  private fun aplicar() {
    sobreBloqueoCrudo(enLlamada || (accion != null && vigente()))
  }

  fun fijarActividad(a: Activity) {
    actividad = WeakReference(a)
    aplicar()
  }

  /** La actividad se pausa (bloqueo, otra app): sin llamada, ya no va encima del bloqueo. */
  fun alPausar() {
    if (!enLlamada) sobreBloqueoCrudo(false)
  }

  /** La app se abrió (o volvió) desde la notificación de la llamada. */
  fun desdeIntent(intent: Intent?) {
    val t = Timbre.deIntent(intent) ?: return
    // Una sola vez: si Android vuelve a entregar el mismo intent (al rotar), no se repite.
    intent?.removeExtra(Timbre.EXTRA_ID)
    // Una notificación vieja (el timbre ya venció): ni encima del bloqueo ni aviso a JS.
    if (t.venceEn <= System.currentTimeMillis()) return
    val a = intent?.getStringExtra(Timbre.EXTRA_ACCION) ?: "ver"
    if (actual == null || actual?.id == t.id) actual = t
    accion = a
    aplicar()
    // Al vencer, si nadie contestó, se quita solo (aunque JS no esté).
    principal.postDelayed({ if (!enLlamada && !vigente()) sobreBloqueoCrudo(false) }, t.venceEn - System.currentTimeMillis() + 1_000)
    oyente?.invoke(t.aMapa(a))
  }

  fun pendiente(): Map<String, Any?>? = if (vigente()) actual?.aMapa(accion) else null

  fun soltar(id: String?) {
    if (id == null || actual?.id == id) {
      actual = null
      accion = null
      silenciada = false
      aplicar()
    }
  }

  /** Terminó (la rechazó la notificación): JS cierra su pantalla. */
  fun terminado(t: Timbre, motivo: String) {
    soltar(t.id)
    oyente?.invoke(t.aMapa(motivo))
  }

  /** JS: hay (o ya no hay) una entrante en pantalla o una llamada entrante en curso. */
  fun llamada(si: Boolean) {
    enLlamada = si
    aplicar()
  }

  private fun sobreBloqueoCrudo(si: Boolean) {
    val a = actividad?.get() ?: return
    a.runOnUiThread {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
        a.setShowWhenLocked(si)
        a.setTurnScreenOn(si)
      } else {
        @Suppress("DEPRECATION")
        val banderas = WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
        if (si) a.window.addFlags(banderas) else a.window.clearFlags(banderas)
      }
    }
  }
}
