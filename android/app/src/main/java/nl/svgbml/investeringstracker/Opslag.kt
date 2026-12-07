package nl.svgbml.investeringstracker

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import java.net.URI

private val Context.opslag: DataStore<Preferences> by preferencesDataStore(name = "tracker")

/** Alles wat de app bewaart: de koppeling, het laatste goede antwoord met tijdstip, en de laatste fout. */
data class Stand(
    val worker: String? = null,
    val code: String? = null,
    val kort: Kort? = null,
    val bijgewerkt: Long = 0,
    val fout: String? = null,
    val ingetrokken: Boolean = false,
) {
    val gekoppeld: Boolean get() = worker != null && code != null && !ingetrokken
}

object Opslag {
    private val WORKER = stringPreferencesKey("worker")
    private val CODE = stringPreferencesKey("code")
    private val ANTWOORD = stringPreferencesKey("antwoord")
    private val BIJGEWERKT = longPreferencesKey("bijgewerkt")
    private val FOUT = stringPreferencesKey("fout")
    private val INGETROKKEN = booleanPreferencesKey("ingetrokken")

    fun stroom(ctx: Context): Flow<Stand> = ctx.applicationContext.opslag.data.map { p ->
        Stand(
            worker = p[WORKER],
            code = p[CODE],
            kort = p[ANTWOORD]?.let { runCatching { Kort.lees(it) }.getOrNull() },
            bijgewerkt = p[BIJGEWERKT] ?: 0,
            fout = p[FOUT],
            ingetrokken = p[INGETROKKEN] ?: false,
        )
    }

    suspend fun lees(ctx: Context): Stand = stroom(ctx).first()

    suspend fun koppel(ctx: Context, worker: String, code: String) {
        ctx.applicationContext.opslag.edit {
            it.clear()
            it[WORKER] = worker
            it[CODE] = code
        }
    }

    suspend fun ontkoppel(ctx: Context) {
        ctx.applicationContext.opslag.edit { it.clear() }
    }

    suspend fun goed(ctx: Context, antwoord: String, op: Long) {
        ctx.applicationContext.opslag.edit {
            it[ANTWOORD] = antwoord
            it[BIJGEWERKT] = op
            it.remove(FOUT)
            it[INGETROKKEN] = false
        }
    }

    suspend fun fout(ctx: Context, tekst: String, ingetrokken: Boolean = false) {
        ctx.applicationContext.opslag.edit {
            it[FOUT] = tekst
            if (ingetrokken) it[INGETROKKEN] = true
        }
    }

    /** Alleen een https-adres zonder pad of gebruikersnaam; geeft de origin terug, of null. */
    fun workerAdres(w: String?): String? {
        if (w.isNullOrBlank()) return null
        return try {
            val u = URI(w.trim())
            if (u.scheme != "https" || u.host.isNullOrBlank() || u.userInfo != null) null
            else "https://" + u.host + (if (u.port > 0) ":" + u.port else "")
        } catch (e: Exception) {
            null
        }
    }

    /** Een code zoals de Worker die maakt (base64url); al het andere wordt geweigerd. */
    fun geldigeCode(t: String?): String? = t?.trim()?.takeIf { it.length in 16..100 && it.all { c -> c.isLetterOrDigit() || c == '-' || c == '_' } }
}
