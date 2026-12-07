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
import java.util.concurrent.TimeUnit

/** Haalt de getallen op en werkt daarna alle widgets bij. */
class VerversWerk(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val u = Repository.ververs(applicationContext)
        Widgets.allesBijwerken(applicationContext)
        return if (u == Repository.Uitkomst.FOUT && runAttemptCount < 2) Result.retry() else Result.success()
    }
}

object Verversen {
    private const val PERIODIEK = "ververs-periodiek"
    private const val NU = "ververs-nu"
    private val net = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

    /** Elke 30 minuten, met netwerk. Bestaat het werk al, dan blijft het staan. */
    fun plan(ctx: Context) {
        val r = PeriodicWorkRequestBuilder<VerversWerk>(30, TimeUnit.MINUTES).setConstraints(net).build()
        WorkManager.getInstance(ctx).enqueueUniquePeriodicWork(PERIODIEK, ExistingPeriodicWorkPolicy.KEEP, r)
    }

    fun nu(ctx: Context) {
        val r = OneTimeWorkRequestBuilder<VerversWerk>().setConstraints(net).build()
        WorkManager.getInstance(ctx).enqueueUniqueWork(NU, ExistingWorkPolicy.REPLACE, r)
    }

    fun stop(ctx: Context) {
        WorkManager.getInstance(ctx).cancelUniqueWork(PERIODIEK)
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
