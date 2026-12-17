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
                    model.pair(scanned: payload)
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
                Button(Words.pair) {
                    model.pair(urlText: address, token: token)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color.acc)
            }
            .padding(ThemeSpacing.edge)
        }
        .background(Color.bg)
    }
}
