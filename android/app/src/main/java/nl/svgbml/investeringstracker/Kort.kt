package nl.svgbml.investeringstracker

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive

/** Het volgende aangekondigde dividend; eur is null zonder bedragen. */
@Serializable
data class Dividend(val tk: String, val dag: String, val dagen: Int? = null, val eur: Double? = null)

/** De laatste dagbeweging van de S&P 500 (slotkoers van dag). */
@Serializable
data class Index(val pct: Double, val dag: String? = null)

/** Een uitkering van deze maand; eur is null zonder bedragen. */
@Serializable
data class Uitkering(val tk: String, val dag: String, val eur: Double? = null)

/** De aangekondigde uitkeringen van deze maand (JJJJ-MM), ook die al geweest zijn; totaal is null zonder bedragen. */
@Serializable
data class Maand(val maand: String, val lijst: List<Uitkering> = emptyList(), val totaal: Double? = null)

/** Groei sinds 1 januari zonder stortingen, met de S&P 500 over dezelfde tijd (tot zijn laatste slotkoers). */
@Serializable
data class Jaar(val jaar: Int, val pct: Double, val sp: Index? = null)

/** Afstand tot de hoogste stand ooit (0 of negatief) en de dag van die top. */
@Serializable
data class Top(val pct: Double, val dag: String)

/** Verdeling over sectoren en landen: [naam, deel], grootste eerst, hoogstens 3 plus 'Overig'. */
@Serializable
data class Spreiding(val sector: List<JsonArray> = emptyList(), val land: List<JsonArray> = emptyList())

/** Het nieuwste bericht over een van je posities. */
@Serializable
data class Bericht(val tk: String, val t: String? = null, val kop: String, val bron: String? = null)

/** Jij en de S&P 500 op dezelfde handelsdag. */
data class Vergelijk(val dag: String, val jij: Double, val sp: Double, val vandaag: Boolean) {
    /** Het verschil in procentpunten. */
    val punten: Double get() = (jij - sp) * 100
}

/** Een positie voor de heatmap: deel van het geheel (0-1) en vandaag (null als onbekend). */
data class Positie(val tk: String, val gewicht: Double, val pct: Double?)

/** Het antwoord van GET /api/kort, alleen de velden die de widgets gebruiken. */
@Serializable
data class Kort(
    val gemeten: String? = null,
    val waarde: Double? = null,
    val rekening: Double? = null,
    val vandaag: Double? = null,
    val vandaagPct: Double? = null,
    val weekPct: Double? = null,
    val bewegers: List<JsonArray> = emptyList(),
    @SerialName("stijgers") val stijgersRuw: List<JsonArray> = emptyList(),
    @SerialName("dalers") val dalersRuw: List<JsonArray> = emptyList(),
    val sp: Index? = null,
    val posities: List<JsonArray> = emptyList(),
    val dagen: List<JsonArray> = emptyList(),
    val maand: Maand? = null,
    val jaar: Jaar? = null,
    val top: Top? = null,
    val spreiding: Spreiding? = null,
    val nieuws: Bericht? = null,
    val reeks: List<Double> = emptyList(),
    val div: Dividend? = null,
) {
    /** De bewegers als ticker en fractie, op grootte van de beweging (zoals de Worker ze stuurt). */
    val lijst: List<Beweger> get() = paren(bewegers)

    /** De 3 hoogste, hoogste eerst. Een oudere Worker stuurt alleen bewegers: dan alleen wat echt stijgt. */
    val stijgers: List<Beweger>
        get() = if (stijgersRuw.isNotEmpty()) paren(stijgersRuw).take(3) else lijst.filter { it.pct > 0 }.sortedByDescending { it.pct }.take(3)

    /** De 3 laagste, laagste eerst; ook als alles stijgt (dan de 3 kleinste stijgers). */
    val dalers: List<Beweger>
        get() = if (stijgersRuw.isNotEmpty()) paren(dalersRuw).take(3) else lijst.filter { it.pct < 0 }.sortedBy { it.pct }.take(3)

    /** De posities voor de heatmap, grootste eerst. */
    val heat: List<Positie>
        get() = posities.mapNotNull { a ->
            val tk = a.getOrNull(0)?.jsonPrimitive?.content ?: return@mapNotNull null
            val g = a.getOrNull(1)?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
            if (g <= 0) null else Positie(tk, g, a.getOrNull(2)?.jsonPrimitive?.doubleOrNull)
        }

    /** Resultaat per handelsdag (oudste eerst), de laatste is vandaag. */
    val dagReeks: List<Pair<String, Double>> get() = paren(dagen).map { it.tk to it.pct }

    /**
     * Jij tegen de S&P op de dag van de laatste slotkoers van de S&P. Is dat vandaag, dan vandaag; anders je resultaat van
     * die dag. Null als die dag er niet bij zit.
     */
    val markt: Vergelijk?
        get() {
            val s = sp ?: return null
            val dg = s.dag ?: return null
            val nu = gemeten?.take(10)
            val jij = if (dg == nu) vandaagPct else dagReeks.lastOrNull { it.first == dg }?.second
            return if (jij == null) null else Vergelijk(dg, jij, s.pct, dg == nu)
        }

    /** De spreiding als lijst [naam, deel] voor sector (0) of land (1). */
    fun delen(land: Boolean): List<Pair<String, Double>> = paren(if (land) spreiding?.land ?: emptyList() else spreiding?.sector ?: emptyList()).map { it.tk to it.pct }

    /** Bijdrage aan vandaag per positie: deel van het geheel maal de beweging (een fractie), de grootste eerst, hoogstens 6. */
    val bijdrage: List<Pair<String, Double>>
        get() = heat.mapNotNull { p -> p.pct?.let { p.tk to p.gewicht * it } }.filter { kotlin.math.abs(it.second) > 0 }
            .sortedByDescending { kotlin.math.abs(it.second) }.take(6)

    /** Het bedrag op de rekening: posities plus vrij saldo, zoals de site; null zonder bedragen. */
    val bedrag: Double? get() = rekening ?: waarde

    val metBedragen: Boolean get() = waarde != null

    private fun paren(l: List<JsonArray>) = l.mapNotNull { a ->
        val tk = a.getOrNull(0)?.jsonPrimitive?.content ?: return@mapNotNull null
        val v = a.getOrNull(1)?.jsonPrimitive?.doubleOrNull ?: return@mapNotNull null
        Beweger(tk, v)
    }

    companion object {
        private val json = Json { ignoreUnknownKeys = true; coerceInputValues = true; isLenient = true }

        fun lees(tekst: String): Kort = json.decodeFromString(serializer(), tekst)
    }
}

data class Beweger(val tk: String, val pct: Double)
