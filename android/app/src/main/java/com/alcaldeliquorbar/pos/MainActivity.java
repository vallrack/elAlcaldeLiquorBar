package com.alcaldeliquorbar.pos;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.IOException;

public class MainActivity extends BridgeActivity {
    private static final String APP_URL = "https://el-alcalde-liquor-bar.vercel.app";
    private static final int CAMERA_PERMISSION_CODE = 1001;

    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraImageUri;
    private ActivityResultLauncher<Intent> fileChooserLauncher;
    private WebView activePrintWebView;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Registrar launcher antes de iniciar UI
        fileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (filePathCallback == null) return;
                Uri[] results = null;
                if (result.getResultCode() == Activity.RESULT_OK) {
                    Intent data = result.getData();
                    if (data != null && (data.getData() != null || data.getClipData() != null)) {
                        results = WebChromeClient.FileChooserParams.parseResult(result.getResultCode(), data);
                    }
                    if (results == null && cameraImageUri != null) {
                        results = new Uri[]{cameraImageUri};
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
                cameraImageUri = null;
            }
        );

        super.onCreate(savedInstanceState);

        if (savedInstanceState != null) {
            String savedUri = savedInstanceState.getString("cameraImageUri");
            if (savedUri != null) {
                cameraImageUri = Uri.parse(savedUri);
            }
        }

        // Evitar que la barra de estado/notificaciones del celular tape el menú superior (Android 15/16 edge-to-edge)
        try {
            WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
            getWindow().setStatusBarColor(Color.parseColor("#0f172a"));
            getWindow().setNavigationBarColor(Color.parseColor("#020617"));
            WindowInsetsControllerCompat insetsController = WindowCompat.getInsetsController(
                getWindow(),
                getWindow().getDecorView()
            );
            if (insetsController != null) {
                insetsController.setAppearanceLightStatusBars(false);
                insetsController.setAppearanceLightNavigationBars(false);
            }
            View rootView = findViewById(android.R.id.content);
            if (rootView != null) {
                rootView.setBackgroundColor(Color.parseColor("#0f172a"));
                ViewCompat.setOnApplyWindowInsetsListener(rootView, (v, windowInsets) -> {
                    Insets bars = windowInsets.getInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime()
                    );
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                    return WindowInsetsCompat.CONSUMED;
                });
            }
        } catch (Exception ignored) {
        }

        // Solicitar permisos de cámara en Android de forma nativa
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                this,
                new String[]{Manifest.permission.CAMERA},
                CAMERA_PERMISSION_CODE
            );
        }

        try {
            WebView webView = getBridge().getWebView();
            if (webView != null) {
                WebSettings settings = webView.getSettings();
                settings.setJavaScriptEnabled(true);
                settings.setDomStorageEnabled(true);
                settings.setDatabaseEnabled(true);
                settings.setMediaPlaybackRequiresUserGesture(false);
                settings.setAllowFileAccess(true);
                webView.addJavascriptInterface(new AndroidPrinterBridge(), "AndroidPOSPrinter");

                // Permitir acceso a cámara (getUserMedia) y selector de archivos / foto nativa (<input type="file">)
                webView.setWebChromeClient(new WebChromeClient() {
                    @Override
                    public void onPermissionRequest(final PermissionRequest request) {
                        runOnUiThread(() -> request.grant(request.getResources()));
                    }

                    @Override
                    public boolean onShowFileChooser(
                        WebView view,
                        ValueCallback<Uri[]> callback,
                        FileChooserParams fileChooserParams
                    ) {
                        if (filePathCallback != null) {
                            filePathCallback.onReceiveValue(null);
                        }
                        filePathCallback = callback;
                        cameraImageUri = null;

                        Intent takePictureIntent = createCameraCaptureIntent();

                        // Si el input pide captura directa con cámara (capture="environment")
                        if (fileChooserParams != null && fileChooserParams.isCaptureEnabled() && takePictureIntent != null) {
                            if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                                ActivityCompat.requestPermissions(
                                    MainActivity.this,
                                    new String[]{Manifest.permission.CAMERA},
                                    CAMERA_PERMISSION_CODE
                                );
                            }
                            try {
                                fileChooserLauncher.launch(takePictureIntent);
                                return true;
                            } catch (Exception ignored) {
                            }
                        }

                        Intent contentSelectionIntent = new Intent(Intent.ACTION_GET_CONTENT);
                        contentSelectionIntent.addCategory(Intent.CATEGORY_OPENABLE);
                        contentSelectionIntent.setType("image/*");

                        Intent chooserIntent = new Intent(Intent.ACTION_CHOOSER);
                        chooserIntent.putExtra(Intent.EXTRA_INTENT, contentSelectionIntent);
                        chooserIntent.putExtra(Intent.EXTRA_TITLE, "Seleccionar imagen o tomar foto");
                        if (takePictureIntent != null) {
                            chooserIntent.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{takePictureIntent});
                        }

                        try {
                            fileChooserLauncher.launch(chooserIntent);
                            return true;
                        } catch (Exception e) {
                            filePathCallback = null;
                            cameraImageUri = null;
                            return false;
                        }
                    }
                });

                if (savedInstanceState == null || webView.getUrl() == null) {
                    webView.loadUrl(APP_URL);
                }
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (cameraImageUri != null) {
            outState.putString("cameraImageUri", cameraImageUri.toString());
        }
    }

    private Intent createCameraCaptureIntent() {
        try {
            File photoDir = new File(getCacheDir(), "camera_captures");
            if (!photoDir.exists()) {
                photoDir.mkdirs();
            }
            File photoFile = File.createTempFile("producto_", ".jpg", photoDir);
            cameraImageUri = FileProvider.getUriForFile(
                this,
                getPackageName() + ".fileprovider",
                photoFile
            );
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, cameraImageUri);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            return intent;
        } catch (IOException | IllegalArgumentException e) {
            cameraImageUri = null;
            return null;
        }
    }

    private class AndroidPrinterBridge {
        @JavascriptInterface
        public void printHtml(final String html, final String jobName, final int paperWidthMm) {
            runOnUiThread(() -> {
                try {
                    WebView printWebView = new WebView(MainActivity.this);
                    activePrintWebView = printWebView;
                    printWebView.setWebViewClient(new WebViewClient() {
                        @Override
                        public void onPageFinished(WebView view, String url) {
                            PrintManager printManager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                            if (printManager == null) return;
                            String cleanJob = (jobName != null && !jobName.isEmpty()) ? jobName : "Ticket-AlcaldePOS";
                            PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(cleanJob);
                            int widthMils = paperWidthMm <= 60 ? 2283 : 3150; // 58mm vs 80mm
                            PrintAttributes.MediaSize mediaSize = new PrintAttributes.MediaSize(
                                "POS_THERMAL_" + paperWidthMm,
                                paperWidthMm + "mm Thermal",
                                widthMils,
                                11000
                            );
                            PrintAttributes attributes = new PrintAttributes.Builder()
                                .setMediaSize(mediaSize)
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                .build();
                            printManager.print(cleanJob, adapter, attributes);
                            activePrintWebView = null;
                        }
                    });
                    printWebView.loadDataWithBaseURL(APP_URL, html, "text/html", "UTF-8", null);
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void openExternalUri(final String uriString) {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(uriString));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(intent);
                } catch (Exception ignored) {
                }
            });
        }
    }
}
