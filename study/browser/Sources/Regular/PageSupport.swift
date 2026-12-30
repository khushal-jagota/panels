import SwiftUI
import Foundation

// Network messages never enter the offline frame. It has only the local answer port.
extension PageAccess {
}

enum SampleDocument {
    static let text = """
    <h3>Lake color</h3>
    <form data-answers><button name="Lake color" value="Blue">Blue</button> <button name="Lake color" value="Green">Green</button></form>
    <details><summary>Show color notes</summary><p>Blue repeats the color of the sky. Green brings out the pine trees on the far bank.</p><p>Check the draft before sending it.</p></details>
    """
}
