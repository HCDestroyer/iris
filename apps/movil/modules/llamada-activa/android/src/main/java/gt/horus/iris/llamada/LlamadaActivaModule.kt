package gt.horus.iris.llamada

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Desde JS (src/campo/telefono-nativo.ts y src/campo/entrantes-nativo.ts):
//  - `LlamadaActivaServicio`: la llamada en curso con la pantalla apagada.
//  - La llamada entrante: la notificación con pantalla completa, silenciarla, quitarla, lo que tocó el
//    técnico (evento «timbre» y `timbrePendiente`) y la app sobre la pantalla bloqueada.
class LlamadaActivaModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LlamadaActiva")

    Events("timbre")

    OnCreate {
      TimbreBus.oyente = { datos -> sendEvent("timbre", datos) }
    }

    OnDestroy {
      TimbreBus.oyente = null
    }

    Function("iniciar") { titulo: String, texto: String ->
      val contexto = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val intent = Intent(contexto, LlamadaActivaServicio::class.java)
        .putExtra(LlamadaActivaServicio.EXTRA_TITULO, titulo)
        .putExtra(LlamadaActivaServicio.EXTRA_TEXTO, texto)
      ContextCompat.startForegroundService(contexto, intent)
      Unit
    }

    Function("detener") {
      appContext.reactContext?.let { contexto ->
        contexto.stopService(Intent(contexto, LlamadaActivaServicio::class.java))
      }
      Unit
    }

    Function("mostrarTimbre") { id: String, titulo: String, numero: String, clave: String, venceEn: Double, urlRechazo: String ->
      val contexto = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      // La misma llamada otra vez (el push repetido con la app al frente): no vuelve a empezar el timbre.
      if (TimbreBus.actual?.id != id) {
        val t = Timbre(id, titulo, numero, clave, venceEn.toLong(), urlRechazo)
        TimbreBus.actual = t
        TimbreBus.silenciada = false
        TimbreNotificacion.mostrar(contexto, t, false)
      }
      Unit
    }

    Function("silenciarTimbre") { id: String ->
      val contexto = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val t = TimbreBus.actual
      if (t != null && t.id == id && !TimbreBus.silenciada) {
        TimbreBus.silenciada = true
        TimbreNotificacion.mostrar(contexto, t, true)
      }
      Unit
    }

    Function("quitarTimbre") { id: String ->
      val t = TimbreBus.actual
      if (t == null || t.id == id) {
        appContext.reactContext?.let { TimbreNotificacion.quitar(it) }
        TimbreBus.soltar(id)
      }
      Unit
    }

    Function("timbrePendiente") {
      TimbreBus.pendiente()
    }

    Function("sobreBloqueo") { si: Boolean ->
      appContext.currentActivity?.let { TimbreBus.fijarActividad(it) }
      TimbreBus.sobreBloqueo(si)
      Unit
    }

    Function("puedePantallaCompleta") {
      val contexto = appContext.reactContext
      if (contexto == null) true else TimbreNotificacion.puedePantallaCompleta(contexto)
    }

    Function("abrirAjustesPantallaCompleta") {
      val contexto = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val accion = if (Build.VERSION.SDK_INT >= 34) Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT else Settings.ACTION_APP_NOTIFICATION_SETTINGS
      val intent = Intent(accion)
        .setData(Uri.parse("package:" + contexto.packageName))
        .putExtra(Settings.EXTRA_APP_PACKAGE, contexto.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        contexto.startActivity(intent)
      } catch (e: Exception) {
        contexto.startActivity(
          Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + contexto.packageName))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
      Unit
    }
  }
}
