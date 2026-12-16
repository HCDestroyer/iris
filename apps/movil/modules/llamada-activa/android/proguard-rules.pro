# Reglas de R8 que este módulo le pasa a la app (consumerProguardFiles) para la llamada por la empresa.
#
# react-native-webrtc: la librería nativa de WebRTC llama clases de org.webrtc por JNI (por nombre),
# así que R8 no debe quitarlas ni renombrarlas; y el decodificador de video AV1 (Dav1dDecoder), que la
# app no usa, referencia una clase que no viene en el paquete. Es la configuración que recomienda
# react-native-webrtc para compilar en release.
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**
