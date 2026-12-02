package com.alcaldeliquorbar.pos;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.IOException;

public class MainActivity extends BridgeActivity {
    private static final String APP_URL = "https://el-alcalde-liquor-bar.vercel.app";
    private static final int CAMERA_PERMISSION_CODE = 1001;

    private ValueCallback<Uri[]> filePathCallback;
    private Uri cameraImageUri;
    private ActivityResultLauncher<Intent> fileChooserLauncher;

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
                    } else if (cameraImageUri != null) {
                        results = new Uri[]{cameraImageUri};
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
                cameraImageUri = null;
            }
        );

        super.onCreate(savedInstanceState);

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

                webView.loadUrl(APP_URL);
            }
        } catch (Exception ignored) {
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
}
