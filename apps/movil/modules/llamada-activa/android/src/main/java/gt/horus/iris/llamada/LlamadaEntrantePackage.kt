package gt.horus.iris.llamada

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

// Engancha la actividad de la app (sin tocar MainActivity): cuando se abre desde la notificación de la
// llamada (pantalla completa o «Contestar»), se muestra sobre la pantalla bloqueada y avisa a JS.
class LlamadaEntrantePackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(OyenteActividad())
}

class OyenteActividad : ReactActivityLifecycleListener {
  override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
    TimbreBus.fijarActividad(activity)
    TimbreBus.desdeIntent(activity.intent)
  }

  override fun onResume(activity: Activity) {
    TimbreBus.fijarActividad(activity)
  }

  override fun onPause(activity: Activity) {
    TimbreBus.alPausar()
  }

  override fun onNewIntent(intent: Intent): Boolean {
    TimbreBus.desdeIntent(intent)
    return false
  }
}
