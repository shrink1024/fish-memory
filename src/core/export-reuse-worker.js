import { prepareExportReuse } from './export-reuse.js';

self.onmessage = async ({data}) => {
    try {
        const result = await prepareExportReuse(data, (done,total) => self.postMessage({progress:[done,total]}));
        self.postMessage({result});
    } catch (error) {
        self.postMessage({error:{message:error.message, kind:error.kind}});
    }
};
