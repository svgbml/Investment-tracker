package nl.svgbml.investeringstracker

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Haalt /api/kort op en bewaart het laatste goede antwoord. Een fout laat het oude antwoord staan. */
object Repository {
    enum class Uitkomst { GOED, FOUT, INGETROKKEN, NIET_GEKOPPELD }

    suspend fun ververs(ctx: Context): Uitkomst = withContext(Dispatchers.IO) {
        val s = Opslag.lees(ctx)
        if (s.worker == null || s.code == null) return@withContext Uitkomst.NIET_GEKOPPELD
        // De code gaat in de kop mee, niet in het adres, en komt nooit in een log of foutmelding
        val con = (URL(s.worker + "/api/kort").openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 20_000
            instanceFollowRedirects = false
            setRequestProperty("Authorization", "Bearer " + s.code)
            setRequestProperty("Accept", "application/json")
        }
        try {
            when (val code = con.responseCode) {
                200 -> {
                    val tekst = con.inputStream.bufferedReader().use { it.readText() }
                    Kort.lees(tekst) // alleen bewaren als het te lezen is
                    Opslag.goed(ctx, tekst, System.currentTimeMillis())
                    Uitkomst.GOED
                }
                401 -> {
                    Opslag.fout(ctx, "De code is ingetrokken. Koppel de app opnieuw.", ingetrokken = true)
                    Uitkomst.INGETROKKEN
                }
                else -> {
                    Opslag.fout(ctx, "De Worker gaf foutcode $code.")
                    Uitkomst.FOUT
                }
            }
        } catch (e: IOException) {
            Opslag.fout(ctx, "Geen verbinding met de Worker.")
            Uitkomst.FOUT
        } catch (e: Exception) {
            Opslag.fout(ctx, "Het antwoord van de Worker was niet te lezen.")
            Uitkomst.FOUT
        } finally {
            con.disconnect()
        }
    }
}
