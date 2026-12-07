package nl.svgbml.investeringstracker

import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong

/** Richting van een beweging: bepaalt de kleur en het pijltje. */
enum class Richting { OP, NEER, GEEN }

data class Pct(val tekst: String, val richting: Richting)

/** Getallen zoals de widgets ze tonen (nl-NL): € 1.728, ▲ 2,40%, ▼ 1,61%. */
object Notatie {
    private val NL: Locale = Locale.forLanguageTag("nl-NL")
    private val MAANDEN = listOf("jan.", "feb.", "mrt.", "apr.", "mei", "jun.", "jul.", "aug.", "sep.", "okt.", "nov.", "dec.")
    val AMSTERDAM: ZoneId = ZoneId.of("Europe/Amsterdam")

    /** € 1.728: hele euro's met een punt per duizendtal. */
    fun bedrag(v: Double): String {
        val n = v.roundToLong()
        val s = abs(n).toString().reversed().chunked(3).joinToString(".").reversed()
        return (if (n < 0) "−€ " else "€ ") + s
    }

    /** € 1,84: met centen, voor het dividend. */
    fun bedragCenten(v: Double): String = "€ " + String.format(NL, "%,.2f", v)

    /** Een fractie als percentage met pijltje en zonder teken; zonder waarde een streepje. */
    fun pct(v: Double?): Pct {
        if (v == null || v.isNaN()) return Pct("–", Richting.GEEN)
        val p = abs(v) * 100
        val tekst = String.format(NL, "%.2f", p) + "%"
        return when {
            p < 0.005 -> Pct(tekst, Richting.GEEN)
            v > 0 -> Pct("▲ $tekst", Richting.OP)
            else -> Pct("▼ $tekst", Richting.NEER)
        }
    }

    /** HH:MM uit 'gemeten' (Amsterdamse tijd, JJJJ-MM-DDTHH:MM…). */
    fun tijd(gemeten: String?): String = if (gemeten != null && gemeten.length >= 16) gemeten.substring(11, 16) else "–"

    /** 12 feb. */
    fun datumKort(dag: String): String = try {
        val d = LocalDate.parse(dag.take(10))
        d.dayOfMonth.toString() + " " + MAANDEN[d.monthValue - 1]
    } catch (e: Exception) {
        dag
    }

    /** Kalenderdagen van vandaag tot de dag; zelf gerekend, zodat het na middernacht klopt zonder nieuw antwoord. */
    fun dagenTot(dag: String, vandaag: LocalDate = LocalDate.now(AMSTERDAM)): Int? = try {
        ChronoUnit.DAYS.between(vandaag, LocalDate.parse(dag.take(10))).toInt()
    } catch (e: Exception) {
        null
    }

    /** Het aftellen in twee delen: het getal en het woord erachter. Bij 0: alleen 'vandaag'. */
    fun aftellen(dagen: Int): Pair<String, String> = when {
        dagen <= 0 -> "" to "vandaag"
        dagen == 1 -> "1" to " dag"
        else -> dagen.toString() to " dagen"
    }
}
