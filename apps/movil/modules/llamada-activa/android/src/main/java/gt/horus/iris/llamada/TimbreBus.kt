package gt.horus.iris.llamada

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.view.WindowManager
import java.lang.ref.WeakReference

// Lo que comparten la notificación, la actividad de la app y el módulo de JS sobre la llamada que suena:
// la llamada actual, lo que tocó el técnico (contestar o ver) y la pantalla sobre el bloqueo. JS lo lee
// con `timbrePendiente()` al abrirse (la app pudo arrancar desde la notificación) y escucha «timbre».
object TimbreBus {
  @Volatile var actual: Timbre? = null
  @Volatile private var accion: String? = null
  @Volatile var silenciada: Boolean = false
  @Volatile var oyente: ((Map<String, Any?>) -> Unit)? = null
  private var actividad: WeakReference<Activity>? = null

  fun fijarActividad(a: Activity) {
    actividad = WeakReference(a)
    if (accion != null && actual != null) sobreBloqueo(true)
  }

  /** La app se abrió (o volvió) desde la notificación de la llamada. */
  fun desdeIntent(intent: Intent?) {
    val t = Timbre.deIntent(intent) ?: return
    val a = intent?.getStringExtra(Timbre.EXTRA_ACCION) ?: "ver"
    // Una sola vez: si Android vuelve a entregar el mismo intent (al rotar), no se repite.
    intent?.removeExtra(Timbre.EXTRA_ID)
    if (actual == null || actual?.id == t.id) actual = t
    accion = a
    sobreBloqueo(true)
    oyente?.invoke(t.aMapa(a))
  }

  fun pendiente(): Map<String, Any?>? = actual?.aMapa(accion)

  fun soltar(id: String?) {
    if (id == null || actual?.id == id) {
      actual = null
      accion = null
      silenciada = false
    }
  }

  /** Terminó (la rechazó la notificación): JS cierra su pantalla. */
  fun terminado(t: Timbre, motivo: String) {
    soltar(t.id)
    oyente?.invoke(t.aMapa(motivo))
  }

  /** La pantalla de la llamada sobre el bloqueo (y enciende la pantalla) mientras suena o se habla. */
  fun sobreBloqueo(si: Boolean) {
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
