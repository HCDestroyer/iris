package gt.horus.iris.llamada

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person

// La notificación de la llamada entrante (estilo llamada de Android): «Rechazar» y «Contestar» del
// sistema, «Silenciar» y la pantalla completa sobre el bloqueo (fullScreenIntent). Suena con el tono de
// llamada del teléfono y se repite hasta que se toca, se silencia, cuelgan o vence.
object TimbreNotificacion {
  const val CANAL = "iris-llamada-entrante"
  const val CANAL_SILENCIO = "iris-llamada-silenciada"
  const val ID_NOTIFICACION = 4702
  private const val TAG = "LlamadaEntrante"

  private fun gestor(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

  fun canales(ctx: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val g = gestor(ctx)
    if (g.getNotificationChannel(CANAL) == null) {
      val c = NotificationChannel(CANAL, "Llamadas entrantes", NotificationManager.IMPORTANCE_HIGH)
      c.description = "Las llamadas de la centralita a tu extensión"
      val audio = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()
      c.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), audio)
      c.enableVibration(true)
      c.vibrationPattern = longArrayOf(0, 800, 600, 800)
      c.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      g.createNotificationChannel(c)
    }
    if (g.getNotificationChannel(CANAL_SILENCIO) == null) {
      val c = NotificationChannel(CANAL_SILENCIO, "Llamadas entrantes silenciadas", NotificationManager.IMPORTANCE_HIGH)
      c.description = "La llamada sigue en pantalla, sin timbre"
      c.setSound(null, null)
      c.enableVibration(false)
      c.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      g.createNotificationChannel(c)
    }
  }

  /** Android 14+: el permiso de pantalla completa (las apps que no son de llamadas lo piden aparte). */
  fun puedePantallaCompleta(ctx: Context): Boolean {
    if (Build.VERSION.SDK_INT < 34) return true
    return gestor(ctx).canUseFullScreenIntent()
  }

  private fun abrir(ctx: Context, t: Timbre, accion: String, codigo: Int): PendingIntent? {
    val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    i.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    t.enIntent(i).putExtra(Timbre.EXTRA_ACCION, accion)
    return PendingIntent.getActivity(ctx, codigo, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun difusion(ctx: Context, t: Timbre, accion: String, codigo: Int): PendingIntent {
    val i = t.enIntent(Intent(ctx, TimbreReceptor::class.java).setAction(accion))
    return PendingIntent.getBroadcast(ctx, codigo, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  @SuppressLint("MissingPermission")
  fun mostrar(ctx: Context, t: Timbre, silenciada: Boolean) {
    canales(ctx)
    val ver = abrir(ctx, t, "ver", 1)
    val contestar = abrir(ctx, t, "contestar", 2)
    if (ver == null || contestar == null) return
    val rechazar = difusion(ctx, t, TimbreReceptor.RECHAZAR, 3)
    val silenciar = difusion(ctx, t, TimbreReceptor.SILENCIAR, 4)
    val persona = Person.Builder().setName(t.titulo).setImportant(true).build()
    val canal = if (silenciada) CANAL_SILENCIO else CANAL
    // En la pantalla bloqueada sin abrir: solo «Llamada entrante», como los demás avisos de la app.
    val publica = NotificationCompat.Builder(ctx, canal)
      .setSmallIcon(android.R.drawable.sym_call_incoming)
      .setContentTitle("Llamada entrante")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .build()
    val b = NotificationCompat.Builder(ctx, canal)
      .setSmallIcon(android.R.drawable.sym_call_incoming)
      .setContentTitle(t.titulo)
      .setContentText(if (t.numero.isNotEmpty() && t.numero != t.titulo) "Llamada de la empresa · ${t.numero}" else "Llamada de la empresa")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(publica)
      .setOngoing(true)
      .setAutoCancel(false)
      .setContentIntent(ver)
      .setFullScreenIntent(ver, true)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(persona, rechazar, contestar))
      .setSilent(silenciada)
    if (!silenciada) {
      b.addAction(NotificationCompat.Action.Builder(android.R.drawable.ic_lock_silent_mode, "Silenciar", silenciar).build())
    }
    val falta = t.venceEn - System.currentTimeMillis()
    if (falta > 0) b.setTimeoutAfter(falta)
    val n = b.build()
    // El tono se repite hasta que pasa algo (como el de una llamada).
    if (!silenciada) n.flags = n.flags or Notification.FLAG_INSISTENT
    try {
      gestor(ctx).notify(ID_NOTIFICACION, n)
    } catch (e: SecurityException) {
      // Sin permiso de notificaciones: la app lo dice en «Yo».
      Log.w(TAG, "No se pudo mostrar la llamada entrante", e)
    }
  }

  fun quitar(ctx: Context) {
    gestor(ctx).cancel(ID_NOTIFICACION)
  }
}
