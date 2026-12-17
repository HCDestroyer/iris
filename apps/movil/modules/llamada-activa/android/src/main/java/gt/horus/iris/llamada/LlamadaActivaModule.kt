package gt.horus.iris.llamada

import android.content.Intent
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Enciende y apaga `LlamadaActivaServicio` desde JS (src/campo/telefono-nativo.ts).
class LlamadaActivaModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LlamadaActiva")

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
  }
}
