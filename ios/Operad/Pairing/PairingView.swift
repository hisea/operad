import SwiftUI

/// Pairing: the camera reads the QR code of `operad pair`; the address and
/// token fields below take the same pair typed in.
struct PairingView: View {
    let model: AppModel

    @State private var address = ""
    @State private var token = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                QRScannerView { payload in
                    _Concurrency.Task { await model.pair(scanned: payload) }
                }
                .frame(height: 280)
                .background(Color.tint)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                Text(Words.scanHint)
                    .font(.footnote)
                    .foregroundStyle(Color.weak)
                if let message = model.pairingMessage {
                    Text(verbatim: message)
                        .font(.footnote)
                        .foregroundStyle(Color.err)
                }
                TextField(Words.address, text: $address)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                SecureField(Words.token, text: $token)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                HStack(spacing: 12) {
                    Button(Words.pair) {
                        _Concurrency.Task { await model.pair(urlText: address, token: token) }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color.acc)
                    .disabled(model.isPairing)
                    if model.isPairing { ProgressView() }
                }
                // A tailnet address answers only through the node, so the
                // node can be turned on before the first pairing.
                if let tailnet = model.tailnet {
                    TailnetSettingsRow(manager: tailnet)
                        .padding(.top, 8)
                }
            }
            .padding(ThemeSpacing.edge)
        }
        .background(Color.bg)
    }
}
