package nl.svgbml.investeringstracker

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

/** Haalt de getallen op en werkt daarna alle widgets bij. */
class VerversWerk(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val u = Repository.ververs(applicationContext)
        Widgets.allesBijwerken(applicationContext)
        if (inputData.getBoolean(Verversen.SCHAKEL, false)) {
            // Een schakel van de ketting plant de volgende, ook na een fout; een mislukte schakel zou de ketting breken
            if (u != Repository.Uitkomst.NIET_GEKOPPELD && u != Repository.Uitkomst.INGETROKKEN) Verversen.volgende(applicationContext)
            return Result.success()
        }
        return if (u == Repository.Uitkomst.FOUT && runAttemptCount < 2) Result.retry() else Result.success()
    }
}

/**
 * Verversen: elke 10 minuten, net als de metingen van de Worker. Android kent geen herhaald werk korter dan 15 minuten,
 * dus dat is een ketting van eenmalige taken die elk de volgende plannen. Daarnaast als vangnet herhaald werk elke
 * 15 minuten, en de widgets vragen zelf elk half uur een update (updatePeriodMillis), die de telefoon ook uit de
 * slaapstand haalt. Slaapt de telefoon (Doze), dan bepaalt Android wanneer het werk draait.
 */
object Verversen {
    const val SCHAKEL = "schakel"
    const val ELKE_MINUTEN = 10L
    private const val PERIODIEK = "ververs-periodiek"
    private const val KETTING = "ververs-ketting"
    private const val NU = "ververs-nu"
    private val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    private fun schakel(vertraging: Long) = OneTimeWorkRequestBuilder<VerversWerk>()
        .setInitialDelay(vertraging, TimeUnit.MINUTES).setConstraints(net).setInputData(workDataOf(SCHAKEL to true)).build()

    /** Ketting en vangnet starten. Bestaan ze al, dan blijven ze staan. */
    fun plan(ctx: Context) {
        val wm = WorkManager.getInstance(ctx)
        val r = PeriodicWorkRequestBuilder<VerversWerk>(15, TimeUnit.MINUTES).setConstraints(net).build()
        // UPDATE: wie de app bijwerkt van 30 naar 15 minuten krijgt het nieuwe ritme zonder opnieuw te koppelen
        wm.enqueueUniquePeriodicWork(PERIODIEK, ExistingPeriodicWorkPolicy.UPDATE, r)
        wm.enqueueUniqueWork(KETTING, ExistingWorkPolicy.KEEP, schakel(ELKE_MINUTEN))
    }

    /** De volgende schakel, achter de lopende aan (APPEND): zo staat er altijd hoogstens één te wachten. */
    fun volgende(ctx: Context) {
        WorkManager.getInstance(ctx).enqueueUniqueWork(KETTING, ExistingWorkPolicy.APPEND_OR_REPLACE, schakel(ELKE_MINUTEN))
    }

    fun nu(ctx: Context) {
        val r = OneTimeWorkRequestBuilder<VerversWerk>().setConstraints(net).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(NU, ExistingWorkPolicy.REPLACE, r)
    }

    fun stop(ctx: Context) {
        WorkManager.getInstance(ctx).cancelUniqueWork(PERIODIEK)
        WorkManager.getInstance(ctx).cancelUniqueWork(KETTING)
    }
}

/** Na een herstart: opnieuw plannen en meteen verversen. */
class BootOntvanger : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        Verversen.plan(ctx)
        Verversen.nu(ctx)
    }
}
