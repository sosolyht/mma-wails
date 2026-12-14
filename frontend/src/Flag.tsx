import 'flag-icons/css/flag-icons.min.css';

// A country's flag from its two-letter code. flag-icons draws it as an image,
// since Windows fonts have no flag emoji.
export default function Flag({code, title}: {code: string, title?: string}) {
    if (!/^[a-z]{2}$/i.test(code)) return null;
    return <span className={`flag fi fi-${code.toLowerCase()}`} title={title ?? code.toUpperCase()} role="img"
                 aria-label={title ?? code.toUpperCase()}/>;
}
